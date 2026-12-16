// claude_records.ts's background tasks, against a reference: random
// sequences of Bash and Monitor calls, their results (a task's id, a plain
// result, none), notifications with and without a status or an event,
// Monitors' expiries, TaskStop and TaskOutput, repeated and out of order,
// with the folds saved and read back between them.  After each record the
// rows the band draws (backgroundTasks, endedTasks, bgRows) must be the
// reference's with its fixes: every difference from the four maps is one
// of their illegal states, which BgTasks leaves out.  Then bgStep as a
// table, a row per transition.
import { test } from "node:test";
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";

import * as cr from "../../src/claude_records.ts";
import type { BgTask, Rec } from "../../src/claude_records.ts";
import { agentFoldOf, agentFoldText } from "../../src/agent_fold.ts";
import * as mf from "../../src/main_fold.ts";
import { bgRows } from "../../src/band_tree.ts";
import { printableText, stripSpace } from "../../src/exact.ts";
import { isDict, pyDig, pyGet, pyHas, pyOr, pyTruthy } from "../../src/py.ts";

// ════════════════════════════════════════════════════════════════════════════
// The code under test.
// ════════════════════════════════════════════════════════════════════════════

/** A thread's background state as the module keeps it. */
type State = cr.BgTasks;

const NOW: { fresh(): State; scan(s: State, r: Rec): void;
  open(s: State): BgTask[]; ended(s: State): BgTask[];
  rows: typeof bgRows; agentSave(s: State): State;
  mainSave(s: State): State } = {
  fresh: () => new Map(),
  scan: (s, r) => cr.scanBackground(r, s),
  open: (s) => cr.backgroundTasks(s),
  ended: (s) => cr.endedTasks(s),
  rows: bgRows,
  agentSave: (s) => agentFoldOf(agentFoldText({ ...cr.newAgentFold(),
    bg: s }, 1, ""))![2].bg,
  mainSave: (s) => {
    const f = mf.newMainFold();
    f.tr.bg = s;
    return mainRoundTrip(f).tr.bg;
  },
};

/** `f` saved whole and read back. */
function mainRoundTrip(f: mf.MainFold): mf.MainFold {
  const got = mf.foldSave(f, mf.foldMeta(new Uint8Array(0), 0))!;
  const files = new Map<string, string>([...got.parts.map(
    ([i, t]) => [mf.partName(i), t] as [string, string]),
  [got.slot, got.head]]);
  return mf.foldLoad((n) => files.get(n) ?? null)!.fold;
}

// ════════════════════════════════════════════════════════════════════════════
// The reference: scanBackground and its readers as they were with four maps,
// copied whole.  Each Fix, where set, is one change the module makes to
// them, named by the illegal state it takes away.
// ════════════════════════════════════════════════════════════════════════════

const FIXES = {
  staleCall: "a Bash or Monitor call whose message a later message " +
    "followed kept its label and command for good, and a result for it " +
    "after that opened a task with them",
  reopened: "a task opened again after it closed was open and closed at " +
    "once: its closed copy kept a place among the closed tasks, and stayed " +
    "with its first end where the reopened task then closed unstamped",
  unsaved: "a fold read back had no closed tasks and no Monitor's latest " +
    "event, where the fold it was saved from had them",
} as const;
type Fix = keyof typeof FIXES;

/** The fixes the module makes. */
const APPLIED: readonly Fix[] = ["staleCall", "reopened", "unsaved"];

const TASK_ID = /<task-id>([^<]+)<\/task-id>/;
const TASK_OUTPUT = /<output-file>([^<]+)<\/output-file>/;
const BG_TOOLS: ReadonlySet<unknown> = new Set(["Bash", "Monitor"]);

/** By task id, of each open task, and by tool-use id, of each call
 * waiting on its result: [label, start, command, output]. */
type BgInfo = Map<string, [string, number | null, string, string]>;

class Old {
  open = new Map<string, string>();
  info: BgInfo = new Map();
  ended = new Map<string, BgTask>();
  /** By task id, the last line of each open Monitor's latest event. */
  events = new Map<string, string>();
  /** staleCall's: the message each call key was made in. */
  msgOf = new Map<string, string>();

  readonly fixes: ReadonlySet<Fix>;

  constructor(fixes: ReadonlySet<Fix>) {
    this.fixes = fixes;
  }

  scan(r: Rec): void {
    const { open, info, ended, events } = this;
    const content = pyDig(r, "message", "content");
    const msg = pyGet(r, "type") === "assistant"
      ? pyDig(r, "message", "id") : null;
    if (this.fixes.has("staleCall") && typeof msg === "string" && msg) {
      for (const [k, m] of this.msgOf) {
        if (m !== msg && info.has(k) && !open.has(k)) info.delete(k);
      }
    }
    const calls: [string, string][] = [];
    if (Array.isArray(content)) {
      for (const b of content) {
        if (!isDict(b)) continue;
        const type = pyGet(b, "type");
        if (type === "tool_use" && BG_TOOLS.has(pyGet(b, "name")) &&
          pyTruthy(pyGet(b, "id"))) {
          const input = pyGet(b, "input");
          info.set(printableText(pyGet(b, "id")),
            [cr.backgroundLabel(input), null, cr.backgroundCommand(input), ""]);
          this.msgOf.set(printableText(pyGet(b, "id")),
            typeof msg === "string" ? msg : "");
        } else if (type === "tool_result" &&
          pyTruthy(pyGet(b, "tool_use_id"))) {
          calls.push([printableText(pyGet(b, "tool_use_id")),
            cr.backgroundOutput(b)]);
        }
      }
    }
    const call = (c: string): boolean => info.has(c) && !open.has(c);
    const opened = (id: string, kind: string): void => {
      const c = calls.find(([k]) => call(k));
      const got = c === undefined ? undefined : info.get(c[0])!;
      info.set(id, [got?.[0] ?? "",
        cr.tsEpoch(pyOr(pyGet(r, "timestamp"), "")), got?.[2] ?? "",
        c?.[1] ?? ""]);
      if (this.fixes.has("reopened")) ended.delete(id);
      open.set(id, kind);
    };
    const closed = (id: string, exit: number | null = null): void => {
      const end = cr.tsEpoch(pyOr(pyGet(r, "timestamp"), ""));
      if (open.has(id) && end !== null) {
        const got = info.get(id);
        const last = events.get(id) ?? "";
        ended.delete(id);
        ended.set(id, { id, kind: open.get(id)!, label: got?.[0] ?? "",
          start: got?.[1] ?? null, command: got?.[2] ?? "",
          output: got?.[3] ?? "", end, ...exit === null ? {} : { exit },
          ...last ? { last } : {} });
        for (const k of [...ended.keys()].slice(0, -cr.BG_ENDED_KEEP)) {
          ended.delete(k);
        }
      }
      open.delete(id);
      info.delete(id);
      events.delete(id);
    };
    const res = pyGet(r, "toolUseResult");
    if (isDict(res)) {
      if (pyTruthy(pyGet(res, "backgroundTaskId"))) {
        opened(printableText(pyGet(res, "backgroundTaskId")), "bash");
      } else if (pyTruthy(pyGet(res, "taskId")) && pyHas(res, "timeoutMs")) {
        opened(printableText(pyGet(res, "taskId")), "monitor");
      } else if (pyTruthy(pyGet(res, "task_id")) && pyHas(res, "message")) {
        closed(printableText(pyGet(res, "task_id")));
      }
      const task = pyGet(res, "task");
      if (isDict(task) && cr.TASK_ENDED.has(pyGet(task, "status"))) {
        closed(printableText(pyOr(pyGet(task, "task_id"), "")));
      }
    }
    for (const [c] of calls) if (call(c)) info.delete(c);
    const text = cr.notificationText(r);
    const m = text ? TASK_ID.exec(text) : null;
    if (m) {
      const id = stripSpace(m[1]);
      const got = open.has(id) ? info.get(id) : undefined;
      const out = TASK_OUTPUT.exec(text);
      if (got && !got[3] && out) got[3] = stripSpace(out[1]);
      const event = open.get(id) === "monitor" ? cr.taskEvent(text) : "";
      if (event) events.set(id, event);
      if (text.includes("<status>") || text.includes(cr.MONITOR_EXPIRED)) {
        closed(id, cr.taskExit(text));
      }
    }
  }

  openRows(): BgTask[] {
    return [...this.open].map(([id, kind]) => {
      const got = this.info.get(id);
      const last = this.events.get(id) ?? "";
      return { id, kind, label: got?.[0] ?? "", start: got?.[1] ?? null,
        command: got?.[2] ?? "", output: got?.[3] ?? "",
        ...last ? { last } : {} };
    });
  }

  endedRows(): BgTask[] {
    return [...this.ended.values()];
  }

  /** A save read back: the open tasks and the calls' labels; the closed
   * tasks and the events too where `unsaved` is fixed. */
  saved(): void {
    this.info = new Map([...this.info].map(([k, [l, t, c, o]]) =>
      [k, [l, t, c, o]]));
    if (!this.fixes.has("unsaved")) {
      this.ended = new Map();
      this.events = new Map();
    }
  }
}

/** bgRows as it was, an open task's id dropped from the closed ones. */
function oldRows(open: readonly BgTask[], gone: readonly BgTask[],
  now: number, linger: number): readonly BgTask[] {
  const ids = new Set(open.map((b) => b.id));
  const still = gone.filter((b) => !ids.has(b.id) &&
    lingers(b.end, now, linger));
  if (!still.length) return open;
  const at = (b: BgTask): number => b.start ?? Infinity;
  return [...open, ...still].sort((x, y) =>
    at(x) === at(y) ? 0 : at(x) < at(y) ? -1 : 1);
}

function lingers(end: number | null | undefined, now: number,
  linger: number): boolean {
  return linger > 0 && typeof end === "number" && now - end < linger;
}

// ════════════════════════════════════════════════════════════════════════════
// Random records.
// ════════════════════════════════════════════════════════════════════════════

/** mulberry32: a seeded PRNG giving floats in [0, 1). */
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

const BASE = Date.parse("2026-11-01T00:00:00.000Z") / 1000;

/** A generator of records over a few call ids, task ids and messages, so
 * that repeats and records out of order come often. */
function records(rand: () => number): () => Rec {
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)];
  const calls = ["tu1", "tu2", "tu3", "tu4", "tu5"];
  const tasks = ["k1", "k2", "k3", "k4", "k5", "k6", "k7", "k8", "k9", "k10",
    "k11", "k12"];
  const msgs = ["msg1", "msg2", "msg3", "msg4"];
  let t = BASE;
  const stamp = (): { timestamp?: string } => {
    t += Math.floor(rand() * 90);
    return rand() < 0.1 ? {}
      : { timestamp: new Date(t * 1000).toISOString() };
  };
  const input = () => {
    const o: Record<string, string> = {};
    if (rand() < 0.5) o.description = pick(["Run tests", "Watch CI", ""]);
    if (rand() < 0.8) {
      o.command = pick(["npm test", "tail -f log\nmore", "cd a && make",
        "gh run watch"]);
    }
    return o;
  };
  const result = (id: string) => ({ type: "tool_result", tool_use_id: id,
    content: rand() < 0.5 ? "done"
      : `Output is being written to: /tmp/t/${pick(tasks)}.output` });
  const note = (id: string): string => {
    let s = `<task-notification><task-id>${id}</task-id>`;
    if (rand() < 0.4) s += `<output-file>/tmp/n/${id}.output</output-file>`;
    const r = rand();
    if (r < 0.35) {
      s += `<status>${pick(["completed", "failed", "killed"])}</status>`;
      if (rand() < 0.6) {
        s += `<summary>Background command "x" ${pick(["completed (exit " +
          "code 0)", "failed with exit code 2", "was stopped"])}</summary>`;
      }
    } else if (r < 0.5) {
      s += "<event>[Monitor expired after 30m with 1 event delivered.]" +
        "</event>";
    } else if (r < 0.85) {
      s += `<event>${pick(["line one\nline two", "&lt;ok&gt;", "", "\n"])}` +
        "</event>";
    }
    return s + "</task-notification>";
  };
  return () => {
    const r = rand();
    if (r < 0.22) {
      // An assistant record: calls, text, or both; one message's records
      // can come apart.
      const blocks: unknown[] = [];
      const n = Math.floor(rand() * 3);
      for (let i = 0; i < n; i++) {
        blocks.push({ type: "tool_use", name: pick(["Bash", "Monitor",
          "Read"]), ...rand() < 0.95 ? { id: pick(calls) } : {},
        input: input() });
      }
      if (rand() < 0.4) blocks.push({ type: "text", text: "ok" });
      return { type: "assistant", ...stamp(), message: {
        ...rand() < 0.9 ? { id: pick(msgs) } : {}, content: blocks } };
    }
    if (r < 0.6) {
      // A tool result, one or two blocks, with what the tool returned.
      const blocks = [result(pick(calls))];
      if (rand() < 0.15) blocks.push(result(pick(calls)));
      const k = rand();
      const id = pick(tasks);
      const res = k < 0.3 ? { backgroundTaskId: id }
        : k < 0.5 ? { taskId: id, timeoutMs: 60000 }
        : k < 0.62 ? { task_id: id, message: "stopped" }
        : k < 0.77 ? { task: { task_id: id, status: pick(["completed",
          "running", "failed", "killed", "stopped", "pending"]) } }
        : k < 0.9 ? { stdout: "hi" } : undefined;
      return { type: "user", ...stamp(), message: { content: blocks },
        ...res === undefined ? {} : { toolUseResult: res } };
    }
    if (r < 0.92) {
      // A notification, as a thread woken with it or as an agent's
      // queued_command.
      const text = note(pick(tasks));
      return rand() < 0.7
        ? { type: "user", ...stamp(), message: { content: text } }
        : { type: "attachment", ...stamp(), attachment: {
          type: "queued_command", prompt: text } };
    }
    return { type: "user", ...stamp(), message: { content: "next" } };
  };
}

// ════════════════════════════════════════════════════════════════════════════
// The differential.
// ════════════════════════════════════════════════════════════════════════════

/** What a thread draws of its background tasks after a record. */
type Shown = { open: BgTask[]; ended: BgTask[]; rows: readonly BgTask[] };

const LINGER = 15 * 60;

/** One random sequence of `n` records through the module and through the
 * reference with the fixes it makes; and for each fix, the steps where
 * the reference without it shows otherwise, and as `none` the steps where
 * the reference without any does, which `found` counts. */
function differential(seed: number, n: number,
  found: Map<Fix | "none", number>): void {
  const rand = prng(seed);
  const next = records(rand);
  const all = new Set(APPLIED);
  const refs = new Map<Fix | "all" | "none", Old>([["all", new Old(all)],
    ["none", new Old(new Set())],
    ...APPLIED.map((f): [Fix, Old] =>
      [f, new Old(new Set(APPLIED.filter((g) => g !== f)))])]);
  let s = NOW.fresh();
  let now = BASE;
  const trace: string[] = [];
  const shownOld = (o: Old): Shown => ({ open: o.openRows(),
    ended: o.endedRows(),
    rows: oldRows(o.openRows(), o.endedRows(), now, LINGER) });
  for (let i = 0; i < n; i++) {
    const r = next();
    if (rand() < 0.06) {
      // A save read back, the agent fold's or the main fold's.
      const main = rand() < 0.5;
      trace.push(main ? "main save" : "agent save");
      s = main ? NOW.mainSave(s) : NOW.agentSave(s);
      for (const o of refs.values()) o.saved();
    } else {
      trace.push(JSON.stringify(r));
      const at = cr.tsEpoch(pyOr(pyGet(r, "timestamp"), ""));
      if (at !== null) now = at;
      NOW.scan(s, r);
      for (const o of refs.values()) o.scan(r);
    }
    const open = NOW.open(s), ended = NOW.ended(s);
    const got: Shown = { open, ended,
      rows: NOW.rows(open, ended, now, LINGER) };
    const where = () => `seed ${seed}, step ${i}:\n` + trace.join("\n");
    assert.deepEqual(got, shownOld(refs.get("all")!), where());
    for (const f of [...all, "none" as const]) {
      if (!isDeepStrictEqual(got, shownOld(refs.get(f)!))) {
        found.set(f, (found.get(f) ?? 0) + 1);
      }
    }
  }
}

test("the background tasks show what the four maps showed, but for their " +
  "illegal states", (t) => {
  const found = new Map<Fix | "none", number>();
  for (let seed = 1; seed <= 1500; seed++) differential(seed, 60, found);
  t.diagnostic(`${found.get("none") ?? 0} of ${1500 * 60} steps differ ` +
    "from the four maps'");
  for (const f of Object.keys(FIXES) as Fix[]) {
    t.diagnostic(`${JSON.stringify(f)}: ${found.get(f) ?? 0} steps ` +
      `(${JSON.stringify(FIXES[f])})`);
    // Each fix shows, so the sequences reach every illegal state.
    assert.ok((found.get(f) ?? 0) > 0, `never reached: ${JSON.stringify(f)}`);
  }
});

// ════════════════════════════════════════════════════════════════════════════
// bgStep, one row per transition of BgEntry's diagram.
// ════════════════════════════════════════════════════════════════════════════

const CALL: cr.BgEntry = { phase: "call", msg: "m1", label: "Run tests",
  command: "npm test" };
const OPEN: cr.BgEntry = { phase: "open", kind: "monitor", label: "Watch",
  start: 10, command: "gh run watch", output: "", last: "ok" };
const CLOSED: cr.BgEntry = { ...OPEN, phase: "closed", end: 20, exit: 0 };

test("bgStep moves each entry as BgEntry's diagram says", () => {
  type Row = [string, [string, cr.BgEntry][], cr.BgEvent,
    [string, cr.BgEntry][]];
  const run = (id: string, at: number | null): cr.BgEvent => ({
    kind: "open", id, task: "bash", at, results: [["c1", "/o"]] });
  const rows: Row[] = [
    ["a call", [], { kind: "call", id: "c1", msg: "m1", label: "Run tests",
      command: "npm test" }, [["c1", CALL]]],
    ["the same message keeps its call", [["c1", CALL]],
      { kind: "message", msg: "m1" }, [["c1", CALL]]],
    ["a later message lets the call go", [["c1", CALL]],
      { kind: "message", msg: "m2" }, []],
    ["a later message keeps open and closed tasks",
      [["k1", OPEN], ["k2", CLOSED]], { kind: "message", msg: "m2" },
      [["k1", OPEN], ["k2", CLOSED]]],
    ["a result opens a task with its call's label", [["c1", CALL]],
      run("k1", 5), [["c1", CALL], ["k1", { phase: "open", kind: "bash",
        label: "Run tests", start: 5, command: "npm test", output: "/o",
        last: "" }]]],
    ["a result with no call opens a task with none, nor its output file",
      [], run("k1", null), [["k1", { phase: "open", kind: "bash", label: "",
        start: null, command: "", output: "", last: "" }]]],
    ["the call answered goes", [["c1", CALL]],
      { kind: "answered", id: "c1" }, []],
    ["an answer leaves a task as it is", [["k1", OPEN]],
      { kind: "answered", id: "k1" }, [["k1", OPEN]]],
    ["an open task takes its first output file", [["k1", OPEN]],
      { kind: "output", id: "k1", output: "/n" },
      [["k1", { ...OPEN, output: "/n" }]]],
    ["a closed task takes none", [["k1", CLOSED]],
      { kind: "output", id: "k1", output: "/n" }, [["k1", CLOSED]]],
    ["an open Monitor takes an event", [["k1", OPEN]],
      { kind: "event", id: "k1", line: "two" },
      [["k1", { ...OPEN, last: "two" }]]],
    ["an open shell takes none", [["k1", { ...OPEN, kind: "bash" }]],
      { kind: "event", id: "k1", line: "two" },
      [["k1", { ...OPEN, kind: "bash" }]]],
    ["an open task closes on a stamp", [["k1", OPEN], ["k2", CLOSED]],
      { kind: "close", id: "k1", at: 30, exit: 2 },
      [["k2", CLOSED], ["k1", { ...OPEN, phase: "closed", end: 30,
        exit: 2 }]]],
    ["an open task ending unstamped goes", [["k1", OPEN]],
      { kind: "close", id: "k1", at: null, exit: null }, []],
    ["a closed task does not close again", [["k1", CLOSED]],
      { kind: "close", id: "k1", at: 40, exit: 1 }, [["k1", CLOSED]]],
    ["a call does not close", [["c1", CALL]],
      { kind: "close", id: "c1", at: 40, exit: 1 }, [["c1", CALL]]],
    ["a closed task opened again is open alone, after the others",
      [["k1", CLOSED], ["k2", OPEN]], run("k1", 50),
      [["k2", OPEN], ["k1", { phase: "open", kind: "bash", label: "",
        start: 50, command: "", output: "", last: "" }]]],
    ["an open task opened again keeps its place and its event",
      [["k1", OPEN], ["k2", OPEN]], run("k1", 50),
      [["k1", { phase: "open", kind: "bash", label: "", start: 50,
        command: "", output: "", last: "ok" }], ["k2", OPEN]]],
  ];
  for (const [name, before, e, after] of rows) {
    const tasks: cr.BgTasks = new Map(before);
    cr.bgStep(tasks, e);
    assert.deepEqual([...tasks], after, name);
  }
});

test("a thread keeps its latest BG_ENDED_KEEP closed tasks", () => {
  const tasks: cr.BgTasks = new Map();
  for (let i = 0; i < cr.BG_ENDED_KEEP + 3; i++) {
    tasks.set(`k${i}`, OPEN);
    cr.bgStep(tasks, { kind: "close", id: `k${i}`, at: i, exit: null });
  }
  assert.deepEqual(cr.endedTasks(tasks).map((b) => b.id),
    Array.from({ length: cr.BG_ENDED_KEEP }, (_, i) => `k${i + 3}`));
});
