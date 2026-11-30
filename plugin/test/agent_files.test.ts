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
} from "../src/claude_records.ts";
import type { AgentFold, AgentReading } from "../src/claude_records.ts";
import { agentFoldText } from "../src/agent_fold.ts";
import { agentOfMeta, lastReply, repliesOfLines } from "../src/agent_message.ts";
import type { AgentLike } from "../src/agent_message.ts";
import { isDict } from "../src/py.ts";
import type { Dict } from "../src/py.ts";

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

const MODULE = new URL("../hooks/transcripts.ts", import.meta.url).href;
const tr: Transcripts = await import(MODULE);

// ════════════════════════════════════════════════════════════════════════════
// The engine.
// ════════════════════════════════════════════════════════════════════════════

type File = { bytes: Uint8Array; mtimeMs: number };

/** A filesystem in memory: files by path, directories implied by them. */
class Disk {
  readonly files = new Map<string, File>();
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

/** The part of `$` the module uses, over `disk`, its clock at `clock.ms`. */
function engine(disk: Disk, clock: { ms: number }) {
  const missing = (path: string) => new Error("no such file: \"" + path + "\"");
  return {
    fs: {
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
        const f = disk.files.get(path);
        if (!f) throw missing(path);
        return opts?.as === "bytes" ? { base64: base64(f.bytes) }
          : decoder.decode(f.bytes);
      },
      async write(path: string, text: string) {
        disk.write(path, encoder.encode(text));
      },
      async list(dir: string) {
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
        return [...names].map(([name, kind]) => {
          const f = disk.files.get(at + name);
          return { name, kind, size: f?.bytes.length ?? 0,
            mtimeMs: f?.mtimeMs ?? 0, isLink: false };
        });
      },
    },
    clock: { async now() { return clock.ms; } },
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
 * transcript is only ever appended to and a module that never saw it go
 * reads on from where it was. */
type Agent = { id: string; dir: string; gen: number; lines: number;
  half: string; metaV: number; gone: "" | "unseen" | "seen" };

/** The session's transcripts and their agents, on `disk`. */
class World {
  readonly disk = new Disk();
  readonly clock = { ms: 1_700_000_000_000 };
  readonly $ = engine(this.disk, this.clock);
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

type Event =
  | { kind: "appear"; id: string; nested: boolean; lines: number }
  | { kind: "grow"; id: string; lines: number; half: boolean }
  | { kind: "vanish"; id: string }
  | { kind: "meta"; id: string; finished: boolean; bom: boolean }
  | { kind: "metaHalf"; id: string }
  | { kind: "metaGone"; id: string }
  | { kind: "render" }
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
  if (r < 0.52) {
    return { kind: "meta", id, finished: rnd() < 0.3, bom: rnd() < 0.05 };
  }
  if (r < 0.58) return { kind: "metaHalf", id };
  if (r < 0.62) return { kind: "metaGone", id };
  if (r < 0.64) return { kind: "switch" };
  return { kind: "render" };
}

/** `e` applied to `w`'s files; `forget` is the module's, for a switch. */
function apply(w: World, e: Event, forget: () => void): void {
  w.clock.ms += 7_000;
  if (e.kind === "render") return;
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
      half: "", metaV: a?.metaV ?? 0, gone: "" };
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
      return;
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

/** The first step of seed `seed`'s `steps` random events where the module
 * reads other than the fresh reader, or keeps more records than the
 * session has agents; null where none does. */
async function firstDiff(seed: number, steps: number):
  Promise<string | null> {
  const rnd = prng(seed);
  const w = new World("seed" + seed);
  const trail: Event[] = [];
  tr.forgetAgentFiles();
  for (let i = 0; i < steps; i++) {
    const e = eventOf(rnd);
    trail.push(e);
    apply(w, e, () => tr.forgetAgentFiles());
    if (e.kind === "switch") {
      if (tr.keptAgentFiles() !== 0) {
        return `seed ${seed} step ${i}: records kept past a switch`;
      }
      continue;
    }
    if (e.kind !== "render" && rnd() < 0.5) continue;
    const got = await seenBy(tr, w);
    for (const a of w.agents.values()) if (a.gone) a.gone = "seen";
    const want = seenFresh(w);
    for (const k of Object.keys(want) as (keyof Seen)[]) {
      try {
        assert.deepEqual(got[k], want[k]);
      } catch {
        return `seed ${seed} step ${i}: ${k} differs\n` +
          `  got:  ${JSON.stringify(got[k])}\n` +
          `  want: ${JSON.stringify(want[k])}\n` +
          `  after: ${trail.map((t) => JSON.stringify(t)).join("\n    ")}`;
      }
    }
    if (tr.keptAgentFiles() > agentsOnDisk(w)) {
      return `seed ${seed} step ${i}: ${tr.keptAgentFiles()} records ` +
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
