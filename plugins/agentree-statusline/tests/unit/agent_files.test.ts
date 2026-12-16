// hooks/transcripts.ts's agent files against a reader that reads every file
// fresh: random sequences of an agent's transcript appearing, growing and
// going, its meta file written whole, written half, rewritten and removed,
// the session switching, and a render after each, which reads what the
// band and the senders read (agentReadings, agentFolds, labelOf,
// sidecarOf, folderAgents, folderReplies).  What the module keeps between
// renders must read as the files do now: a meta file that would not parse
// is read again once it changes, and one rewritten or removed reads as it
// is.  It keeps one record per agent file listed, and none once the
// session switches.
//
// The engine beneath is a filesystem in memory, its mtimes rising with
// every write.  hooks/ type-checks against Claude Code's types, which
// tsconfig.json leaves out, so the module is imported by a path tsc does
// not follow and typed here by what the test calls.
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  agentLabelOf, agentReadingOf, foldAgentBytes, newAgentFold,
} from "../../src/claude_records.ts";
import type { AgentFold, AgentReading } from "../../src/claude_records.ts";
import { agentFoldText } from "../../src/agent_fold.ts";
import { agentOfMeta, lastReply, repliesOfLines } from "../../src/agent_message.ts";
import type { AgentLike } from "../../src/agent_message.ts";
import { isDict } from "../../src/py.ts";
import type { Dict } from "../../src/py.ts";

type Listed = { path: string; size: number; mtimeMs: number };

/** What the test calls of hooks/transcripts.ts. */
type Transcripts = {
  agentFiles($: Engine, transcript: string): Promise<Listed[]>;
  agentReadings($: Engine, transcript: string):
    Promise<[string, AgentReading][]>;
  agentFolds(paths: readonly string[]): Map<string, AgentFold>;
  folderAgents($: Engine, transcript: string): Promise<AgentLike[]>;
  folderReplies($: Engine, transcript: string, agents: readonly AgentLike[]):
    Promise<[AgentLike, string][]>;
  sidecarOf($: Engine, path: string): Promise<Dict | null>;
  labelOf(path: string): [string, string];
  forgetAgentFiles(): void;
  keptAgentFiles(): number;
};

const MODULE = new URL("../../hooks/transcripts.ts", import.meta.url).href;
const tr: Transcripts = await import(MODULE);

// ════════════════════════════════════════════════════════════════════════════
// The engine.
// ════════════════════════════════════════════════════════════════════════════

type File = { bytes: Uint8Array; mtimeMs: number };

/** A filesystem in memory: files by path, directories implied by them,
 * and of the files those that are symbolic links to a file, `links`. */
class Disk {
  readonly files = new Map<string, File>();
  readonly links = new Set<string>();
  #mtime = 1_700_000_000_000;

  write(path: string, bytes: Uint8Array): void {
    this.#mtime += 1000;
    this.files.set(path, { bytes, mtimeMs: this.#mtime });
  }

  remove(path: string): void {
    this.files.delete(path);
  }

  isDir(path: string): boolean {
    const dir = path.endsWith("/") ? path : path + "/";
    for (const p of this.files.keys()) if (p.startsWith(dir)) return true;
    return false;
  }
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Bytes as standard base64, as `$.fs.read` answers `as: 'bytes'`. */
function base64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

type Engine = ReturnType<typeof engine>;

/** Which calls fail for a while, as a disk that will not answer does:
 * `$.fs.list` of the directories `list` holds, and `$.fs.read` of the
 * files `read` holds. */
type Faults = {
  list: (dir: string) => boolean; read: (path: string) => boolean;
};

const NO_FAULTS = { list: () => false, read: () => false };

/** The part of `$` the module uses, over `disk`, its clock at `clock.ms`,
 * failing as `fail` says. */
function engine(disk: Disk, clock: { ms: number }, fail: Faults) {
  const missing = (path: string) => new Error("no such file: \"" + path + "\"");
  return {
    fs: {
      async exists(path: string) {
        return disk.files.has(path) || disk.isDir(path);
      },
      async stat(path: string) {
        const f = disk.files.get(path);
        if (f) {
          return { kind: "file" as const, size: f.bytes.length,
            mtimeMs: f.mtimeMs, isLink: false };
        }
        if (disk.isDir(path)) {
          return { kind: "dir" as const, size: 0, mtimeMs: 0, isLink: false };
        }
        throw missing(path);
      },
      async read(path: string, opts?: { as?: string }) {
        if (fail.read(path)) throw new Error("read failed: \"" + path + "\"");
        const f = disk.files.get(path);
        if (!f) throw missing(path);
        return opts?.as === "bytes" ? { base64: base64(f.bytes) }
          : decoder.decode(f.bytes);
      },
      async write(path: string, text: string) {
        disk.write(path, encoder.encode(text));
      },
      async list(dir: string) {
        if (fail.list(dir)) throw new Error("list failed: \"" + dir + "\"");
        const at = dir.endsWith("/") ? dir : dir + "/";
        const names = new Map<string, "file" | "dir">();
        for (const p of disk.files.keys()) {
          if (!p.startsWith(at)) continue;
          const rest = p.slice(at.length);
          const cut = rest.indexOf("/");
          names.set(cut < 0 ? rest : rest.slice(0, cut),
            cut < 0 ? "file" : "dir");
        }
        if (!names.size) throw missing(dir);
        // A link is `other`, its size and mtime 0, as `$.fs.list` has it.
        return [...names].map(([name, kind]) => {
          const f = disk.files.get(at + name);
          return disk.links.has(at + name)
            ? { name, kind: "other" as const, size: 0, mtimeMs: 0,
              isLink: true }
            : { name, kind, size: f?.bytes.length ?? 0,
              mtimeMs: f?.mtimeMs ?? 0, isLink: false };
        });
      },
    },
    clock: {
      async now() { return clock.ms; },
      // The clock never moves on its own: a sleep ends only when aborted.
      sleep(_ms: number, opts?: { signal?: AbortSignal }) {
        return new Promise<void>((_, fail) => opts?.signal?.addEventListener(
          "abort", () => fail(new Error("aborted"))));
      },
    },
    env: {
      async get(name: string) {
        return ({ HOME: "/home", AGENTREE_STATUSLINE_STATE_DIR: "/state",
          CLAUDE_CONFIG_DIR: "/claude" } as Record<string, string>)[name];
      },
    },
    process: {
      async run() {
        return { exitCode: 1, stdout: "", stderr: "no shell in tests",
          isStdoutTruncated: false, isStderrTruncated: false };
      },
    },
    ui: { async log() {} },
  };
}

// ════════════════════════════════════════════════════════════════════════════
// The files.
// ════════════════════════════════════════════════════════════════════════════

/** mulberry32: a seeded PRNG, uniform in [0, 1). */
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

/** One line of an agent's transcript: a user turn, or an assistant
 * message with a reply and usage. */
function agentLine(id: string, gen: number, n: number): string {
  const ts = new Date(Date.UTC(2026, 10, 16, 12, 0, n)).toISOString();
  if (n % 3 === 0) {
    return JSON.stringify({ type: "user", timestamp: ts, promptId: "p" + n,
      cwd: "/work", message: { role: "user", content: "go " + n } });
  }
  return JSON.stringify({ type: "assistant", timestamp: ts,
    requestId: `req_${id}_${gen}_${n}`, cwd: "/work",
    message: { id: `msg_${id}_${gen}_${n}`, role: "assistant",
      model: "claude-opus-5",
      content: [{ type: "text", text: `reply ${id} ${gen} ${n}` }],
      usage: { input_tokens: n + 1, output_tokens: 2 * n + 1 } } });
}

/** An agent's meta file, whole, its `v`th version. */
function metaText(id: string, v: number, finished: boolean): string {
  return JSON.stringify({ agentType: v % 2 ? "Explore" : "general-purpose",
    description: `task ${id} v${v}`, ...(v % 3 ? { name: "n" + id } : {}),
    ...(finished ? { finished: true } : {}) });
}

/** One agent of the world: where its files are, how far its transcript
 * has been written, and of what generation `gen`: a transcript that
 * comes back once a render has seen it gone (`gone` "seen") holds new
 * lines, and one that comes back unseen the lines it held, since a
 * transcript is only ever appended to.  A transcript replaced unseen
 * (`replace`) holds new lines.  `rewritten`: its transcript has gone, or
 * been replaced, since the last render that listed every folder, so its
 * fold may start over. */
type Agent = { id: string; dir: string; gen: number; lines: number;
  half: string; metaV: number; gone: "" | "unseen" | "seen";
  rewritten: boolean };

/** The session's transcripts and their agents, on `disk`, the calls that
 * fail for a while in `fail`. */
class World {
  readonly disk = new Disk();
  readonly clock = { ms: 1_700_000_000_000 };
  readonly fail: Faults = { ...NO_FAULTS };
  readonly $ = engine(this.disk, this.clock, this.fail);
  session = 0;
  agents = new Map<string, Agent>();
  readonly name: string;

  constructor(name: string) {
    this.name = name;
  }

  get transcript(): string {
    return `/claude/projects/p/${this.name}-s${this.session}.jsonl`;
  }

  get subagents(): string {
    return this.transcript.slice(0, -".jsonl".length) + "/subagents";
  }
}

const jsonlOf = (a: Agent) => `${a.dir}/agent-${a.id}.jsonl`;
const metaOf = (a: Agent) => `${a.dir}/agent-${a.id}.meta.json`;

/** Where a render's listings fail: none, the `subagents/` folder, or the
 * nested folder under it the agents of a workflow are in. */
type ListFault = "none" | "top" | "nested";

type Event =
  | { kind: "appear"; id: string; nested: boolean; lines: number }
  | { kind: "grow"; id: string; lines: number; half: boolean }
  | { kind: "vanish"; id: string }
  | { kind: "replace"; id: string; lines: number }
  | { kind: "meta"; id: string; finished: boolean; bom: boolean }
  | { kind: "metaHalf"; id: string }
  | { kind: "metaGone"; id: string }
  | { kind: "render" }
  | { kind: "flaky"; list: ListFault; read: boolean }
  | { kind: "switch" };

const IDS = ["a1", "b2", "c3", "d4", "e5"];

/** A random event, from `rnd`. */
function eventOf(rnd: () => number): Event {
  const id = IDS[Math.floor(rnd() * IDS.length)];
  const r = rnd();
  if (r < 0.14) {
    return { kind: "appear", id, nested: rnd() < 0.25,
      lines: Math.floor(rnd() * 4) };
  }
  if (r < 0.34) {
    return { kind: "grow", id, lines: 1 + Math.floor(rnd() * 2),
      half: rnd() < 0.3 };
  }
  if (r < 0.40) return { kind: "vanish", id };
  if (r < 0.44) {
    return { kind: "replace", id, lines: 1 + Math.floor(rnd() * 2) };
  }
  if (r < 0.54) {
    return { kind: "meta", id, finished: rnd() < 0.3, bom: rnd() < 0.05 };
  }
  if (r < 0.59) return { kind: "metaHalf", id };
  if (r < 0.62) return { kind: "metaGone", id };
  if (r < 0.64) return { kind: "switch" };
  if (r < 0.74) {
    const f = rnd();
    const list: ListFault = f < 0.45 ? "top" : f < 0.8 ? "nested" : "none";
    return { kind: "flaky", list, read: list === "none" || rnd() < 0.4 };
  }
  return { kind: "render" };
}

/** `e` applied to `w`'s files; `forget` is the module's, for a switch. */
function apply(w: World, e: Event, forget: () => void): void {
  w.clock.ms += 7_000;
  if (e.kind === "render" || e.kind === "flaky") return;
  if (e.kind === "switch") {
    w.session += 1;
    w.agents = new Map();
    forget();
    return;
  }
  const a = w.agents.get(e.id);
  if (e.kind === "appear") {
    if (a && w.disk.files.has(jsonlOf(a))) return;
    const dir = e.nested ? w.subagents + "/workflows/wf" : w.subagents;
    const next: Agent = { id: e.id, dir: a?.dir ?? dir,
      gen: (a?.gen ?? 0) + (!a || a.gone === "seen" ? 1 : 0), lines: 0,
      half: "", metaV: a?.metaV ?? 0, gone: "",
      rewritten: a?.rewritten ?? false };
    w.agents.set(e.id, next);
    let text = "";
    for (; next.lines < e.lines; next.lines++) {
      text += agentLine(next.id, next.gen, next.lines) + "\n";
    }
    w.disk.write(jsonlOf(next), encoder.encode(text));
    return;
  }
  if (!a) return;
  const old = w.disk.files.get(jsonlOf(a))?.bytes;
  switch (e.kind) {
    case "grow": {
      if (!old) return;
      let text = a.half;
      a.half = "";
      for (let i = 0; i < e.lines; i++, a.lines++) {
        const line = agentLine(a.id, a.gen, a.lines) + "\n";
        if (e.half && i === e.lines - 1) {
          const cut = Math.floor(line.length / 2);
          text += line.slice(0, cut);
          a.half = line.slice(cut);
        } else {
          text += line;
        }
      }
      const add = encoder.encode(text);
      const all = new Uint8Array(old.length + add.length);
      all.set(old);
      all.set(add, old.length);
      w.disk.write(jsonlOf(a), all);
      return;
    }
    case "vanish":
      if (!old) return;
      w.disk.remove(jsonlOf(a));
      a.half = "";
      a.gone = "unseen";
      a.rewritten = true;
      return;
    case "replace": {
      // Removed and written again, longer and of a new generation, before
      // any listing sees it gone.
      if (!old) return;
      const lines = a.lines + e.lines;
      a.gen += 1;
      a.half = "";
      a.rewritten = true;
      let text = "";
      for (a.lines = 0; a.lines < lines; a.lines++) {
        text += agentLine(a.id, a.gen, a.lines) + "\n";
      }
      w.disk.remove(jsonlOf(a));
      w.disk.write(jsonlOf(a), encoder.encode(text));
      return;
    }
    case "meta":
      a.metaV += 1;
      w.disk.write(metaOf(a), encoder.encode((e.bom ? "﻿" : "") +
        metaText(a.id, a.metaV, e.finished)));
      return;
    case "metaHalf": {
      const whole = metaText(a.id, a.metaV + 1, false);
      w.disk.write(metaOf(a),
        encoder.encode(whole.slice(0, Math.floor(whole.length / 2))));
      return;
    }
    case "metaGone":
      w.disk.remove(metaOf(a));
      return;
    default: {
      const never: never = e;
      throw new Error("no such event: " + JSON.stringify(never));
    }
  }
}

// ════════════════════════════════════════════════════════════════════════════
// What a render reads.
// ════════════════════════════════════════════════════════════════════════════

/** What one render reads of the session's agents. */
type Seen = {
  files: string[];
  readings: [string, AgentReading][];
  folds: [string, string][];
  labels: [string, [string, string]][];
  sidecars: [string, Dict | null][];
  agents: AgentLike[];
  replies: [string, string][];
};

/** What the module reads of `w`, in the order the plugin asks it. */
async function seenBy(t: Transcripts, w: World): Promise<Seen> {
  const readings = await t.agentReadings(w.$, w.transcript);
  const files = (await t.agentFiles(w.$, w.transcript)).map((f) => f.path);
  const folds = t.agentFolds(files);
  const sidecars: [string, Dict | null][] = [];
  for (const p of files) sidecars.push([p, await t.sidecarOf(w.$, p)]);
  const agents = await t.folderAgents(w.$, w.transcript);
  return {
    files, readings,
    folds: files.filter((p) => folds.has(p))
      .map((p) => [p, agentFoldText(folds.get(p)!, 0, "")]),
    labels: files.map((p) => [p, t.labelOf(p)]),
    sidecars, agents,
    replies: (await t.folderReplies(w.$, w.transcript, agents))
      .map(([a, r]) => [a.id ?? "", r]),
  };
}

/** `text` as JSON, null where it will not parse. */
function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** What a reader that reads every file fresh reads of `w`. */
function seenFresh(w: World): Seen {
  const under = w.subagents + "/";
  const files = [...w.disk.files.keys()]
    .filter((p) => p.startsWith(under) && /\/agent-[^/]*\.jsonl$/.test(p))
    .sort();
  // A meta file's text as `$.fs.read` answers it.
  const metaText = (p: string) => {
    const f = w.disk.files.get(p.slice(0, -".jsonl".length) + ".meta.json");
    return f ? decoder.decode(f.bytes) : null;
  };
  const foldOf = (p: string) => {
    const f = newAgentFold();
    foldAgentBytes(f, w.disk.files.get(p)!.bytes);
    return f;
  };
  const agents: AgentLike[] = [];
  const replies: [string, string][] = [];
  for (const p of [...w.disk.files.keys()].sort()) {
    const m = /^agent-(.+)\.meta\.json$/.exec(p.slice(under.length));
    if (!p.startsWith(under) || !m) continue;
    const a = agentOfMeta(m[1], parsed(decoder.decode(
      w.disk.files.get(p)!.bytes)));
    if (!a) continue;
    agents.push(a);
    const body = w.disk.files.get(under + "agent-" + m[1] + ".jsonl")?.bytes;
    replies.push([m[1], body?.length
      ? lastReply(repliesOfLines(decoder.decode(body), false)) : ""]);
  }
  return {
    files,
    readings: files.map((p) => [p, agentReadingOf(foldOf(p))]),
    folds: files.map((p) => [p, agentFoldText(foldOf(p), 0, "")]),
    labels: files.map((p) => {
      const t = metaText(p);
      return [p, agentLabelOf(p, t === null ? null : encoder.encode(t))];
    }),
    sidecars: files.map((p) => {
      const t = metaText(p);
      const d = t === null ? null : parsed(t);
      return [p, isDict(d) ? d : null];
    }),
    agents, replies,
  };
}

/** How many agents `w`'s session has files of, a transcript or a meta
 * file: the most records the module may keep. */
function agentsOnDisk(w: World): number {
  const under = w.subagents + "/";
  const ids = new Set<string>();
  for (const p of w.disk.files.keys()) {
    const m = /\/agent-([^/]+?)(?:\.meta\.json|\.jsonl)$/.exec(p);
    if (p.startsWith(under) && m) ids.add(p.slice(0, -m[0].length) + m[1]);
  }
  return ids.size;
}

/** The folder `fault` makes listings of fail, in `w`'s session: null for
 * none. */
function faultyDir(w: World, fault: ListFault): string | null {
  return fault === "top" ? w.subagents
    : fault === "nested" ? w.subagents + "/workflows" : null;
}

/** The faults of `e` on `w`: listings of its folder, and everything under
 * it, fail, and where `e.read`, reads of every agent file. */
function faultsOf(w: World, e: { list: ListFault; read: boolean }): Faults {
  const dir = faultyDir(w, e.list);
  const agents = w.subagents + "/";
  return {
    list: (d) => dir !== null && (d === dir || d.startsWith(dir + "/")),
    read: (p) => e.read && p.startsWith(agents),
  };
}

/** The transcripts on `w`'s disk under `dir`. */
function transcriptsUnder(w: World, dir: string): string[] {
  return [...w.disk.files.keys()]
    .filter((p) => p.startsWith(dir + "/") && /\/agent-[^/]*\.jsonl$/.test(p));
}

/** A render of `w` with the faults of `e`, which must let go of no record
 * under the folder whose listing failed: each fold held there before is
 * held after.  The folds held, by path; else what was let go. */
async function flakyRender(w: World, e: { list: ListFault; read: boolean }):
  Promise<Map<string, AgentFold> | string> {
  const dir = faultyDir(w, e.list);
  const before = tr.agentFolds(dir === null ? [] : transcriptsUnder(w, dir));
  Object.assign(w.fail, faultsOf(w, e));
  try {
    await seenBy(tr, w);
  } finally {
    Object.assign(w.fail, NO_FAULTS);
  }
  const after = tr.agentFolds([...before.keys()]);
  const lost = [...before.keys()].filter((p) => after.get(p) !== before.get(p));
  return lost.length ? `folds let go by a failed listing: ${lost}` : before;
}

/** The first step of seed `seed`'s `steps` random events where the module
 * reads other than the fresh reader, keeps more records than the session
 * has agents, or reads again from its start a file whose fold it held
 * before a listing failed; null where none does.  A render whose calls
 * fail is followed by one whose calls do not, which must read as the
 * fresh reader does. */
async function firstDiff(seed: number, steps: number):
  Promise<string | null> {
  const rnd = prng(seed);
  const w = new World("seed" + seed);
  const trail: Event[] = [];
  tr.forgetAgentFiles();
  for (let i = 0; i < steps; i++) {
    const e = eventOf(rnd);
    trail.push(e);
    const at = () => `seed ${seed} step ${i}: ` ;
    const after = () =>
      `\n  after: ${trail.map((t) => JSON.stringify(t)).join("\n    ")}`;
    apply(w, e, () => tr.forgetAgentFiles());
    if (e.kind === "switch") {
      if (tr.keptAgentFiles() !== 0) return at() + "records kept past a switch";
      continue;
    }
    let held = new Map<string, AgentFold>();
    if (e.kind === "flaky") {
      const got = await flakyRender(w, e);
      if (typeof got === "string") return at() + got + after();
      held = got;
    } else if (e.kind !== "render" && rnd() < 0.5) {
      continue;
    }
    const got = await seenBy(tr, w);
    for (const a of w.agents.values()) if (a.gone) a.gone = "seen";
    const want = seenFresh(w);
    for (const k of Object.keys(want) as (keyof Seen)[]) {
      try {
        assert.deepEqual(got[k], want[k]);
      } catch {
        return at() + `${k} differs\n` +
          `  got:  ${JSON.stringify(got[k])}\n` +
          `  want: ${JSON.stringify(want[k])}` + after();
      }
    }
    // Each fold held through a failed listing is read on from, not again
    // from the start, but for a file rewritten meanwhile.
    const rewritten = new Set([...w.agents.values()]
      .filter((a) => a.rewritten).map(jsonlOf));
    const folds = tr.agentFolds([...held.keys()]);
    const reread = [...held].filter(([p, f]) =>
      !rewritten.has(p) && folds.get(p) !== f).map(([p]) => p);
    if (reread.length) return at() + `read again: ${reread}` + after();
    for (const a of w.agents.values()) a.rewritten = false;
    if (tr.keptAgentFiles() > agentsOnDisk(w)) {
      return at() + `${tr.keptAgentFiles()} records ` +
        `kept for ${agentsOnDisk(w)} agents`;
    }
  }
  return null;
}

// ════════════════════════════════════════════════════════════════════════════
// The tests.
// ════════════════════════════════════════════════════════════════════════════

test("random agent files read as a fresh reader reads them", async () => {
  const diffs: string[] = [];
  for (let seed = 1; seed <= 120; seed++) {
    const diff = await firstDiff(seed, 60);
    if (diff !== null) diffs.push(diff);
  }
  assert.deepEqual(diffs.map((d) => d.split("\n")[0]), [],
    diffs.slice(0, 2).join("\n"));
});

test("a meta file written half reads once it is written whole", async () => {
  const w = new World("half");
  tr.forgetAgentFiles();
  apply(w, { kind: "appear", id: "a1", nested: false, lines: 2 }, () => {});
  apply(w, { kind: "metaHalf", id: "a1" }, () => {});
  assert.deepEqual(await tr.folderAgents(w.$, w.transcript), []);
  apply(w, { kind: "meta", id: "a1", finished: false, bom: false }, () => {});
  assert.deepEqual((await tr.folderAgents(w.$, w.transcript))
    .map((a) => a.description), ["task a1 v1"]);
});

test("a meta file rewritten finished reads as finished", async () => {
  const w = new World("finished");
  tr.forgetAgentFiles();
  apply(w, { kind: "appear", id: "a1", nested: false, lines: 2 }, () => {});
  apply(w, { kind: "meta", id: "a1", finished: false, bom: false }, () => {});
  assert.deepEqual((await tr.folderAgents(w.$, w.transcript))
    .map((a) => a.status), [""]);
  apply(w, { kind: "meta", id: "a1", finished: true, bom: false }, () => {});
  assert.deepEqual((await tr.folderAgents(w.$, w.transcript))
    .map((a) => a.status), ["completed"]);
});

test("an agent file gone from the listing is let go", async () => {
  const w = new World("gone");
  tr.forgetAgentFiles();
  apply(w, { kind: "appear", id: "a1", nested: false, lines: 2 }, () => {});
  apply(w, { kind: "meta", id: "a1", finished: false, bom: false }, () => {});
  await seenBy(tr, w);
  assert.equal(tr.keptAgentFiles(), 1);
  apply(w, { kind: "vanish", id: "a1" }, () => {});
  apply(w, { kind: "metaGone", id: "a1" }, () => {});
  await seenBy(tr, w);
  assert.equal(tr.keptAgentFiles(), 0);
});

test("a failed listing keeps each fold to read on from", async () => {
  for (const list of ["top", "nested"] as const) {
    const w = new World("flaky-" + list);
    tr.forgetAgentFiles();
    const none = () => {};
    apply(w, { kind: "appear", id: "a1", nested: false, lines: 3 }, none);
    apply(w, { kind: "appear", id: "b2", nested: true, lines: 3 }, none);
    apply(w, { kind: "meta", id: "a1", finished: false, bom: false }, none);
    await seenBy(tr, w);
    const paths = transcriptsUnder(w, w.subagents).sort();
    const before = tr.agentFolds(paths);
    assert.equal(before.size, 2);
    const kept = tr.keptAgentFiles();
    apply(w, { kind: "grow", id: "a1", lines: 2, half: false }, none);
    apply(w, { kind: "grow", id: "b2", lines: 2, half: false }, none);
    const got = await flakyRender(w, { list, read: false });
    assert.equal(typeof got, "object", String(got));
    assert.equal(tr.keptAgentFiles(), kept);
    assert.deepEqual(await seenBy(tr, w), seenFresh(w));
    const after = tr.agentFolds(paths);
    for (const p of paths) assert.equal(after.get(p), before.get(p), p);
  }
});

test("a transcript replaced between two listings is folded from its start",
  async () => {
    const w = new World("replaced");
    tr.forgetAgentFiles();
    apply(w, { kind: "appear", id: "a1", nested: false, lines: 4 }, () => {});
    await seenBy(tr, w);
    apply(w, { kind: "replace", id: "a1", lines: 2 }, () => {});
    const got = await seenBy(tr, w);
    const want = seenFresh(w);
    assert.deepEqual(got.readings, want.readings);
    assert.deepEqual(got.folds, want.folds);
  });

test("a linked transcript keeps its fold through a listing of its folder",
  async () => {
    const w = new World("linked");
    tr.forgetAgentFiles();
    apply(w, { kind: "appear", id: "a1", nested: false, lines: 3 }, () => {});
    apply(w, { kind: "meta", id: "a1", finished: false, bom: false }, () => {});
    const path = jsonlOf(w.agents.get("a1")!);
    w.disk.links.add(path);
    assert.deepEqual((await tr.agentFiles(w.$, w.transcript))
      .map((f) => f.path), [path]);
    await tr.agentReadings(w.$, w.transcript);
    const fold = tr.agentFolds([path]).get(path);
    assert.ok(fold);
    await tr.folderAgents(w.$, w.transcript);
    assert.equal(tr.agentFolds([path]).get(path), fold);
  });

test("a label reads its meta file as last read until it is read again",
  async () => {
    const w = new World("label");
    tr.forgetAgentFiles();
    apply(w, { kind: "appear", id: "a1", nested: false, lines: 2 }, () => {});
    apply(w, { kind: "meta", id: "a1", finished: false, bom: false }, () => {});
    const a = w.agents.get("a1")!;
    await tr.agentReadings(w.$, w.transcript);
    const was = agentLabelOf(jsonlOf(a), w.disk.files.get(metaOf(a))!.bytes);
    assert.deepEqual(tr.labelOf(jsonlOf(a)), was);
    apply(w, { kind: "meta", id: "a1", finished: true, bom: false }, () => {});
    await tr.agentFiles(w.$, w.transcript);
    assert.deepEqual(tr.labelOf(jsonlOf(a)), was);
  });

// A refresh and a subagent receipt read the agents at once: each reads on
// the folds the module holds, in place, so the later waits on the earlier
// and finds nothing new to read.
test("two agent readings at once read each file on once, the later " +
  "waiting on the earlier", async () => {
  const w = new World("overlap");
  tr.forgetAgentFiles();
  apply(w, { kind: "appear", id: "a1", nested: false, lines: 3 }, () => {});
  apply(w, { kind: "meta", id: "a1", finished: false, bom: false }, () => {});
  await tr.agentReadings(w.$, w.transcript);
  apply(w, { kind: "grow", id: "a1", lines: 4, half: false }, () => {});
  const path = jsonlOf(w.agents.get("a1")!);
  const reads: string[] = [];
  const $ = { ...w.$, fs: { ...w.$.fs,
    read(p: string, opts?: { as?: string }) {
      reads.push(p);
      return w.$.fs.read(p, opts);
    } } };
  const [a, b] = await Promise.all([tr.agentReadings($, w.transcript),
    tr.agentReadings($, w.transcript)]);
  assert.equal(reads.filter((p) => p === path).length, 1);
  assert.deepEqual(b, a);
  tr.forgetAgentFiles();
  assert.deepEqual(a, await tr.agentReadings(w.$, w.transcript));
});
