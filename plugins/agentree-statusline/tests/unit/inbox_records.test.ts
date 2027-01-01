// hooks/inbox.ts's fold, one record per file whose state says what it
// holds, against a reference that keeps the same fold as four collections
// keyed by path (each file's entry, stamp and rest, and the paths still
// unchecked against their files).  Both are driven through the same random
// sequences of reloads from the save, files appearing, growing, rewritten,
// unreadable and gone, the clock moving and saves failing, and at each step
// must count the same inboxes and save the same text.
//
// The hooks import 'claude-code', whose types only Claude Code writes, so
// they are loaded by URL, which `tsc -p .` does not follow; each reload
// loads hooks/inbox.ts afresh, with nothing kept.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  inboxDeliveriesOf, inboxSendsOf, inboxTally,
} from "../../src/claude_records.ts";
import { joinPath } from "../../src/exact.ts";
import {
  foldInboxEntry, INBOX_CHECK_BYTES, INBOX_SLOTS, inboxFoldDir,
  inboxFoldLoad, inboxFoldText, inboxTailDigest, newInboxEntry,
} from "../../src/inbox_fold.ts";
import type { InboxEntry } from "../../src/inbox_fold.ts";
import { CONFIG } from "../../hooks/config.ts";

type Listed = { path: string; size: number; mtimeMs: number };
type Counts = Map<string, number>;
type InboxNow = ($: Fake, transcript: string, agents: readonly Listed[],
  targets: ReadonlyMap<string, string>, since: number | null) =>
  Promise<Counts>;
type Engine = {
  readRange($: Fake, path: string, start: number, end: number,
    size?: number): Promise<Uint8Array>;
  readText($: Fake, path: string): Promise<string | null>;
  placesOf($: Fake): Promise<{ stateDir: string }>;
};
type Log = { log($: Fake, what: string, err?: unknown): Promise<void> };

const HOOKS = new URL("../../hooks/", import.meta.url).href;
const engine: Engine = await import(HOOKS + "engine.ts");
const { log }: Log = await import(HOOKS + "log.ts");
let loads = 0;

/** hooks/inbox.ts loaded afresh: a reload of the plugin. */
async function newInbox(): Promise<InboxNow> {
  return (await import(HOOKS + "inbox.ts?load=" + ++loads)).inboxNow;
}

const ENV: Record<string, string> = {
  HOME: "/h", AGENTREE_STATUSLINE_STATE_DIR: "/h/state",
};
const TRANSCRIPT = "/h/p/s.jsonl";
const AIDS = ["a0", "a1", "a2", "a3"];
const agentPath = (aid: string) => `/h/p/s/subagents/agent-${aid}.jsonl`;
const DIR = inboxFoldDir(ENV.AGENTREE_STATUSLINE_STATE_DIR, TRANSCRIPT);

// ════════════════════════════════════════════════════════════════════════════
// The reference: the fold kept as four collections keyed by path.
// ════════════════════════════════════════════════════════════════════════════

type Rest = { sends: [number, string][]; got: number[] };
type Kept = {
  entries: Map<string, InboxEntry>; stamps: Map<string, string>;
  rests: Map<string, Rest>; unchecked: Set<string>;
  seq: number; dirty: boolean; savedAt: number;
};
const PIECE = 8 * 1024 * 1024;

/** The reference's inboxNow, with its own kept folds: a fresh one is a
 * reload. */
function referenceInbox(): InboxNow {
  const kept = new Map<string, Kept>();
  const { readRange, readText, placesOf } = engine;

  async function loadKept($: Fake, dir: string): Promise<Kept> {
    const [entries, seq] = inboxFoldLoad(await Promise.all(
      INBOX_SLOTS.map((n) => readText($, joinPath(dir, n)))));
    return { entries, stamps: new Map(), rests: new Map(),
      unchecked: new Set(entries.keys()), seq, dirty: false,
      savedAt: -Infinity };
  }

  function forget(k: Kept, path: string): boolean {
    k.stamps.delete(path);
    k.rests.delete(path);
    k.unchecked.delete(path);
    return k.entries.delete(path);
  }

  async function tailAt($: Fake, path: string, pos: number, size: number):
    Promise<string> {
    return inboxTailDigest(await readRange($, path,
      Math.max(0, pos - INBOX_CHECK_BYTES), pos, size));
  }

  async function readOn($: Fake, k: Kept, f: Listed, main: boolean):
    Promise<void> {
    const stamp = f.size + ":" + f.mtimeMs;
    if (k.stamps.get(f.path) === stamp && k.entries.has(f.path)) return;
    try {
      let e = k.entries.get(f.path);
      if (e && (e.pos > f.size || (k.unchecked.has(f.path) &&
        await tailAt($, f.path, e.pos, f.size) !== e.tail))) e = undefined;
      k.unchecked.delete(f.path);
      const from = e?.pos ?? -1;
      e ??= newInboxEntry();
      let rest: Uint8Array = new Uint8Array(0);
      let want = PIECE;
      while (e.pos < f.size) {
        const end = Math.min(f.size, e.pos + want);
        const data = await readRange($, f.path, e.pos, end, f.size);
        const whole = data.lastIndexOf(10) + 1;
        if (end < f.size && whole === 0) {
          want *= 2;
          continue;
        }
        foldInboxEntry(e, data.subarray(0, whole), main);
        want = PIECE;
        if (end === f.size) {
          rest = data.subarray(whole);
          break;
        }
      }
      if (e.pos !== from) {
        e.tail = await tailAt($, f.path, e.pos, f.size);
        e.mtime = String(Math.round(f.mtimeMs * 1e6));
        k.dirty = true;
      }
      k.entries.set(f.path, e);
      k.stamps.set(f.path, stamp);
      k.rests.set(f.path, { sends: inboxSendsOf(rest),
        got: main ? [] : inboxDeliveriesOf(rest) });
    } catch {
      k.dirty = forget(k, f.path) || k.dirty;
    }
  }

  async function save($: Fake, dir: string, k: Kept): Promise<void> {
    if (!k.dirty) return;
    const now = await $.clock.now();
    if (now - k.savedAt < CONFIG.foldSaveMs) return;
    k.savedAt = now;
    try {
      await $.fs.write(joinPath(dir, INBOX_SLOTS[(k.seq + 1) % 2]),
        inboxFoldText(k.entries, k.seq + 1));
      k.seq += 1;
      k.dirty = false;
    } catch (err) {
      void log($, "inbox fold not saved", err);
    }
  }

  return async ($, transcript, agents, targets, since) => {
    if (!targets.size) return new Map();
    try {
      const st = await $.fs.stat(transcript).catch(() => null);
      const files: Listed[] = st?.kind === "file"
        ? [{ path: transcript, size: st.size, mtimeMs: st.mtimeMs }] : [];
      files.push(...agents);
      const { stateDir } = await placesOf($);
      const dir = inboxFoldDir(stateDir, transcript);
      const k = kept.get(transcript) ?? await loadKept($, dir);
      kept.set(transcript, k);
      const listed = new Set(files.map((f) => f.path));
      for (const p of Array.from(k.entries.keys())) {
        if (!listed.has(p)) k.dirty = forget(k, p) || k.dirty;
      }
      const read = new Set<string>();
      const at = async (f: Listed) => {
        if (!read.has(f.path)) {
          read.add(f.path);
          await readOn($, k, f, f.path === transcript);
        }
        return k.entries.has(f.path);
      };
      const sent = new Map<string, number[]>();
      for (const f of files) {
        if (since !== null && f.mtimeMs / 1000 < since) continue;
        if (!await at(f)) continue;
        const rest = k.rests.get(f.path)?.sends ?? [];
        for (const [t, target] of [...k.entries.get(f.path)!.sends, ...rest]) {
          if (!targets.has(target)) continue;
          if (!sent.has(target)) sent.set(target, []);
          sent.get(target)!.push(t);
        }
      }
      const byPath = new Map(files.map((f) => [f.path, f]));
      const got = new Map<string, number[]>();
      for (const aid of sent.keys()) {
        const f = byPath.get(targets.get(aid)!);
        got.set(aid, f && f.path !== transcript && await at(f)
          ? [...k.entries.get(f.path)!.got, ...k.rests.get(f.path)?.got ?? []]
          : []);
      }
      await save($, dir, k);
      return inboxTally(sent, (aid) => got.get(aid) ?? []);
    } catch (err) {
      void log($, "inbox not counted", err);
      return new Map();
    }
  };
}

// ════════════════════════════════════════════════════════════════════════════
// The world: an engine over files in memory.
// ════════════════════════════════════════════════════════════════════════════

type File = { data: Uint8Array; mtimeMs: number; broken: boolean };
const encoder = new TextEncoder();

/** The engine's `$` as the fold uses it, over files in memory: a broken
 * file stats but will not read, and while `writeFails` no fold saves.
 * Each save of the fold is kept in `saves`. */
class Fake {
  files = new Map<string, File>();
  now = lastMtime + 1;
  writeFails = false;
  saves: [string, string][] = [];
  clock = { now: async () => this.now };
  env = { get: async (k: string) => ENV[k] };
  session = { id: async () => "s" };
  ui = { log: () => {} };
  process = {
    run: async (): Promise<never> => {
      throw new Error("no processes");
    },
  };
  fs = {
    stat: async (path: string) => {
      const f = this.files.get(path);
      if (!f) throw new Error("no file " + JSON.stringify(path));
      return { kind: "file" as const, size: f.data.length,
        mtimeMs: f.mtimeMs };
    },
    read: async (path: string, opts?: { as: "bytes" }) => {
      const f = this.files.get(path);
      if (!f || f.broken) {
        throw new Error("will not read " + JSON.stringify(path));
      }
      return opts?.as === "bytes"
        ? { base64: Buffer.from(f.data).toString("base64") }
        : new TextDecoder().decode(f.data);
    },
    write: async (path: string, text: string) => {
      const ours = path.startsWith(DIR + "/");
      if (ours && this.writeFails) {
        throw new Error("will not write " + JSON.stringify(path));
      }
      if (ours) this.saves.push([path, text]);
      this.files.set(path, { data: encoder.encode(text), mtimeMs: this.now,
        broken: false });
    },
  };
}

// ════════════════════════════════════════════════════════════════════════════
// Events.
// ════════════════════════════════════════════════════════════════════════════

/** mulberry32: the same numbers for the same seed. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Event =
  | { kind: "reload" }
  | { kind: "tick"; ms: number }
  | { kind: "append"; path: string; text: string; mtimeMs: number }
  | { kind: "rewrite"; path: string; text: string; mtimeMs: number }
  | { kind: "remove"; path: string }
  | { kind: "break" | "fix"; path: string; mtimeMs: number }
  | { kind: "writeFails"; on: boolean };

type Query = {
  targets: [string, string][]; since: number | null; stale: boolean;
};

// Every mtime is new across the whole run: hooks/engine.ts keeps bytes it
// read under a file's size and mtime, for every world alike.
let lastMtime = 1_800_000_000_000;
function mtimeAt(now: number): number {
  lastMtime = Math.max(lastMtime + 1, now);
  return lastMtime;
}

let stampSeconds = 0;

/** A line some file might hold: a send to one of the agents or to one
 * not counted, a delivery, a handback, or neither. */
function record(r: () => number): string {
  const ts = new Date(Date.UTC(2026, 0, 1) + ++stampSeconds * 1000)
    .toISOString().replace(/\.\d+Z$/, "Z");
  const pick = r();
  if (pick < 0.35) {
    const to = r() < 0.85 ? AIDS[Math.floor(r() * AIDS.length)] : "zz";
    return JSON.stringify({ type: "user", timestamp: ts, toolUseResult: {
      message: `Message queued for delivery to ${to} at its next tool round.`,
    } });
  }
  if (pick < 0.6) {
    return JSON.stringify({ type: "user", timestamp: ts,
      origin: { kind: r() < 0.5 ? "peer" : "coordinator" } });
  }
  if (pick < 0.7) {
    return JSON.stringify({ type: "user", timestamp: ts,
      origin: { kind: "peer", handback: true } });
  }
  return JSON.stringify({ type: "assistant", timestamp: ts, n: pick });
}

/** Text that is lines, cut anywhere: a record split across appends, or
 * left with no newline as a file's rest. */
function lines(r: () => number, n: number): string {
  let s = "";
  for (let i = 0; i < n; i++) s += record(r) + "\n";
  return s.slice(0, Math.max(1, Math.floor(s.length * (0.5 + r()))));
}

/** The next event, from what `w` holds. */
function nextEvent(r: () => number, w: Fake): Event {
  const all = [TRANSCRIPT, ...AIDS.map(agentPath)];
  const any = () => all[Math.floor(r() * all.length)];
  const there = all.filter((p) => w.files.has(p));
  const some = () => there.length ? there[Math.floor(r() * there.length)]
    : any();
  const pick = r();
  if (pick < 0.08) return { kind: "reload" };
  if (pick < 0.2) {
    return { kind: "tick",
      ms: r() < 0.5 ? CONFIG.foldSaveMs + 1 : Math.floor(r() * 5000) };
  }
  if (pick < 0.55) {
    return { kind: "append", path: any(), text: lines(r, 1 + Math.floor(r() * 4)),
      mtimeMs: mtimeAt(w.now) };
  }
  if (pick < 0.65) {
    // Shorter, as long or longer than it was, so an entry is past its end,
    // or its check digest no longer matches.
    const p = some();
    const was = w.files.get(p)?.data.length ?? 0;
    let text = lines(r, 1 + Math.floor(r() * 4));
    if (r() < 0.4 && was > 0) {
      text = (text.repeat(1 + Math.ceil(was / text.length))).slice(0, was);
    }
    return { kind: "rewrite", path: p, text, mtimeMs: mtimeAt(w.now) };
  }
  if (pick < 0.73) return { kind: "remove", path: some() };
  if (pick < 0.8) return { kind: "break", path: some(), mtimeMs: mtimeAt(w.now) };
  if (pick < 0.88) return { kind: "fix", path: some(), mtimeMs: mtimeAt(w.now) };
  if (pick < 0.93) return { kind: "writeFails", on: r() < 0.5 };
  return { kind: "tick", ms: 0 };
}

function apply(w: Fake, e: Event): void {
  switch (e.kind) {
    case "reload":
      return;
    case "tick":
      w.now += e.ms;
      return;
    case "append": {
      const was = w.files.get(e.path);
      const add = encoder.encode(e.text);
      const data = new Uint8Array((was?.data.length ?? 0) + add.length);
      data.set(was?.data ?? new Uint8Array(0));
      data.set(add, was?.data.length ?? 0);
      w.files.set(e.path, { data, mtimeMs: e.mtimeMs,
        broken: was?.broken ?? false });
      return;
    }
    case "rewrite":
      w.files.set(e.path, { data: encoder.encode(e.text), mtimeMs: e.mtimeMs,
        broken: w.files.get(e.path)?.broken ?? false });
      return;
    case "remove":
      w.files.delete(e.path);
      return;
    case "break":
    case "fix": {
      const f = w.files.get(e.path);
      if (f) {
        w.files.set(e.path, { ...f, mtimeMs: e.mtimeMs,
          broken: e.kind === "break" });
      }
      return;
    }
    case "writeFails":
      w.writeFails = e.on;
      return;
    default:
      return e satisfies never;
  }
}

function nextQuery(r: () => number, w: Fake): Query {
  const targets: [string, string][] = [];
  for (const aid of AIDS) if (r() < 0.6) targets.push([aid, agentPath(aid)]);
  if (r() < 0.05) targets.push(["zz", TRANSCRIPT]);
  const since = r() < 0.75 ? null : (w.now - Math.floor(r() * 20_000)) / 1000;
  return { targets, since, stale: r() < 0.1 };
}

/** The agent files as a directory walk lists them. */
function listing(w: Fake): Listed[] {
  return AIDS.map(agentPath).filter((p) => w.files.has(p)).map((path) => ({
    path, size: w.files.get(path)!.data.length,
    mtimeMs: w.files.get(path)!.mtimeMs,
  }));
}

type Side = { w: Fake; inboxNow: InboxNow; load: () => Promise<InboxNow> };

/** `s` after `q`: the counts, and what it saved. */
async function step(s: Side, q: Query, agents: Listed[]):
  Promise<{ counts: [string, number][]; saves: [string, string][] }> {
  const counts = await s.inboxNow(s.w, TRANSCRIPT, agents,
    new Map(q.targets), q.since);
  return { counts: [...counts].sort(), saves: s.w.saves.splice(0) };
}

const SEEDS = 300;
const STEPS = 60;

test("hooks/inbox.ts counts and saves as the four-map reference does, " +
  "step by step", async () => {
  for (let seed = 1; seed <= SEEDS; seed++) {
    const r = prng(seed);
    const ref: Side = { w: new Fake(), inboxNow: referenceInbox(),
      load: async () => referenceInbox() };
    const now: Side = { w: new Fake(), inboxNow: await newInbox(),
      load: newInbox };
    let stale = listing(ref.w);
    const trace: string[] = [];
    for (let i = 0; i <= STEPS; i++) {
      // The last step lets the clock past the save interval, so whatever
      // is left unsaved is saved.
      const e: Event = i === STEPS
        ? { kind: "tick", ms: CONFIG.foldSaveMs + 1 } : nextEvent(r, ref.w);
      const q = nextQuery(r, ref.w);
      trace.push(JSON.stringify([e, q]));
      for (const s of [ref, now]) {
        apply(s.w, e);
        if (e.kind === "reload") s.inboxNow = await s.load();
      }
      const fresh = listing(ref.w);
      const agents = q.stale ? stale : fresh;
      stale = fresh;
      const want = await step(ref, q, agents);
      const got = await step(now, q, agents);
      assert.deepEqual(got, want,
        `seed ${seed}, step ${i}; events and queries:\n${trace.join("\n")}`);
    }
  }
});
