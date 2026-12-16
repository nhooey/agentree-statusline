// agent_lifecycle.ts against the derivations it replaced, over random
// statuses, usages, waits and clocks, and agentStart against the two start
// formulas it replaced, over random folds.
//
// The oracle below is the replaced code as it stood, each copy named for
// where it was: agent_row.ts's agentState, parked and its `live`,
// band_tree.ts's ended and its two `last_seen ?? last_epoch` copies,
// stateSince's `pyOr` copy, runningParents' test, the failed-or-killed
// tests, and the starts of subagent_tasks.ts's inboxTargets and taskOf.
// Where the two differ, the test names the difference and asserts the
// side kept.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  E_MODE_AGENTS, E_MODE_API_ERROR, E_MODE_ETA, E_MODE_HELD, E_MODE_MONITOR,
  E_MODE_QUEUED, E_MODE_SHELL, E_PHASE_END, E_PHASE_PAUSE, E_PHASE_RUN,
  E_TOOL, E_WAIT, E_WORK, E_MODE_DONE, E_MODE_FAILED, E_MODE_KILLED,
} from "../../src/spec.ts";
import { pyOr, pyTruthy } from "../../src/py.ts";
import type { Dict } from "../../src/py.ts";
import { charSlice } from "../../src/exact.ts";
import { newAgentFold, WAITING_TOOLS } from "../../src/claude_records.ts";
import type { AgentFold, Span } from "../../src/claude_records.ts";
import { strOr, ua } from "../../src/agent_row.ts";
import {
  etaRunOut, holdsParent, lifecycle, parseStatus, stopped,
} from "../../src/agent_lifecycle.ts";
import { agentStart, agentUsageOf } from "../../src/subagent_tasks.ts";

// ════════════════════════════════════════════════════════════════════════════
// The oracle: the replaced code.
// ════════════════════════════════════════════════════════════════════════════

const END_MARK: ReadonlyMap<string, string> = new Map([
  ["completed", E_MODE_DONE], ["failed", E_MODE_FAILED],
  ["killed", E_MODE_KILLED]]);
const PAUSE_MARK: ReadonlyMap<string, string> = new Map([
  ["bash", E_MODE_SHELL], ["monitor", E_MODE_MONITOR]]);

function uaList(u: unknown, k: string): readonly any[] {
  const v = ua(u, k, []);
  return pyTruthy(v) ? (v as readonly any[]) : [];
}

function oldEtaLeft(eta: unknown, now: number): boolean {
  if (!Array.isArray(eta) || eta.length < 2) return false;
  const at = Number(eta[0]), left = Number(eta[1]);
  return left > 0 && at + left > now;
}

function oldParked(status: string, eta: unknown, now: number,
  waitingOn = false, background: unknown = []): boolean {
  return status === "waiting" || (status === "completed" &&
    (oldEtaLeft(eta, now) || waitingOn || pyTruthy(background)));
}

function oldAgentState(status: string, usage: unknown, waitingOn: boolean,
  now: number): [string, string] {
  if (status === "running") {
    const names = uaList(usage, "pending").map((p) => p[1]);
    const mode = ua(usage, "eta") === null ? ""
      : names.some((n) => WAITING_TOOLS.has(n)) ? E_WAIT
      : names.length ? E_TOOL : E_WORK;
    return [E_PHASE_RUN, mode];
  }
  if (status === "pending") return [E_PHASE_PAUSE, E_MODE_QUEUED];
  const eta = ua(usage, "eta");
  const bg = ua(usage, "background", []);
  const t = now;
  if (pyTruthy(ua(usage, "api_error", false)) &&
    (status === "completed" || status === "failed")) {
    return [oldParked(status, eta, t, waitingOn, bg) ? E_PHASE_PAUSE
      : E_PHASE_END, E_MODE_API_ERROR];
  }
  if (oldParked(status, eta, t, waitingOn, bg)) {
    const kinds = uaList(usage, "background").map((b) => b[1]);
    const woke = (["bash", "monitor"] as const).find((k) => kinds.includes(k));
    return [E_PHASE_PAUSE, waitingOn ? E_MODE_AGENTS
      : woke !== undefined ? PAUSE_MARK.get(woke)!
      : status === "waiting" ? E_MODE_HELD : E_MODE_ETA];
  }
  const end = END_MARK.get(status);
  if (end !== undefined) return [E_PHASE_END, end];
  return status ? [charSlice(status, null, 2), ""] : ["", ""];
}

/** agentCells' `live`. */
function oldLive(status: string, usage: unknown, waitingOn: boolean,
  now: number): boolean {
  return status === "running" || oldParked(status, ua(usage, "eta"), now,
    waitingOn, ua(usage, "background", []));
}

/** band_tree.ts's ended, with the task's id in `busy` where waitingOn. */
function oldEnded(t: Dict, u: Dict, busy: ReadonlySet<string>,
  now: number): boolean {
  const s = String(t.status ?? "");
  if (s === "failed" || s === "killed") return true;
  return s === "completed" && !oldParked(s, u.eta, now, busy.has(String(t.id)),
    u.background);
}

/** runningParents' test of each task. */
function oldHoldsParent(t: Dict): boolean {
  return t.status === "running" || t.status === "pending";
}

/** backgroundCount's, inheritedEtas', etaReading's and inboxTargets'
 * test, each of the status as strOr or taskStatus gave it. */
function oldStopped(status: string): boolean {
  return status === "failed" || status === "killed";
}

/** forestOf's endOf and stampedSplit's `end`. */
function oldTreeEnd(u: Dict): unknown {
  return u.last_seen ?? u.last_epoch;
}

/** stateSince's, for a paused or ended row. */
function oldSinceEnd(usage: unknown): unknown {
  return pyOr(ua(usage, "last_seen"), ua(usage, "last_epoch"));
}

/** inboxTargets' start of each agent. */
function oldInboxStart(f: AgentFold | null): number | null {
  const starts = f === null ? [] : [f.work[0]?.[0], f.spanState[0],
    f.lastSeen].filter((t): t is number => typeof t === "number");
  return starts.length ? Math.min(...starts) : null;
}

/** taskOf's start, in seconds, off the usage agentUsageOf makes of `f`. */
function oldTaskStart(f: AgentFold | null): number | null {
  const usage = f === null ? null : agentUsageOf(f);
  const starts: number[] = [];
  if (usage !== null) {
    const work = usage.work as Span[];
    if (work.length) starts.push(work[0][0]);
    for (const k of ["open_at", "last_seen"]) {
      if (typeof usage[k] === "number") starts.push(usage[k] as number);
    }
  }
  return starts.length ? Math.min(...starts) : null;
}

// ════════════════════════════════════════════════════════════════════════════
// Random inputs.
// ════════════════════════════════════════════════════════════════════════════

/** mulberry32: a seeded stream of floats in [0, 1). */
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

type Rand = {
  readonly f: () => number;
  readonly pick: <T>(xs: readonly T[]) => T;
  readonly int: (lo: number, hi: number) => number;
  readonly chance: (p: number) => boolean;
};

function rand(seed: number): Rand {
  const f = prng(seed);
  const int = (lo: number, hi: number): number =>
    lo + Math.floor(f() * (hi - lo + 1));
  return { f, int, pick: (xs) => xs[int(0, xs.length - 1)],
    chance: (p) => f() < p };
}

const T0 = 1786847000;
const WAITING = [...WAITING_TOOLS];
const STATUSES: readonly unknown[] = ["pending", "running", "waiting",
  "completed", "failed", "killed", "idle", "", "paused", "stopped",
  "async_launched", "🟢", "⚫ done", null, undefined, 0, false, 7];

function randomEta(r: Rand, now: number): unknown {
  return r.pick([null, [], ["x"],
    [now + r.int(-900, 900), r.pick([0, Infinity, r.int(1, 600),
      -r.int(1, 60)])]]);
}

/** A usage: null, a value of another shape, or a dict holding each field
 * or not. */
function randomUsage(r: Rand, now: number): unknown {
  if (r.chance(0.08)) return r.pick([null, "x", [], 3]);
  const out: Dict = {};
  const maybe = (k: string, v: () => unknown): void => {
    if (r.chance(0.8)) out[k] = v();
  };
  maybe("eta", () => randomEta(r, now));
  maybe("background", () => r.pick([[], null, false,
    Array.from({ length: r.int(1, 3) }, (_, i) =>
      ["b" + i, r.pick(["bash", "monitor", "agent"])])]));
  maybe("pending", () => r.pick([[], null,
    Array.from({ length: r.int(1, 3) }, () =>
      [now - r.int(0, 600), r.pick([...WAITING, "Read", "Bash", "Edit"])])]));
  maybe("api_error", () => r.pick([true, false, 0, 1, null]));
  maybe("last_seen", () => r.pick([null, 0, now - r.int(0, 900)]));
  maybe("last_epoch", () => r.pick([null, 0, now - r.int(0, 900)]));
  return out;
}

/** A fold whose spans, open span, tools and last record are any numbers,
 * in any order. */
function randomFold(r: Rand): AgentFold {
  const f = newAgentFold();
  const t = (): number => T0 + r.int(-600, 600);
  for (let i = r.int(0, 2); i > 0; i--) {
    const a = t();
    f.work.push([a, a + r.int(0, 60)]);
  }
  if (r.chance(0.7)) {
    const a = t();
    f.spanState = [a, a + r.pick([0, 0, r.int(1, 60)])];
  }
  for (let i = r.int(0, 2); i > 0; i--) {
    f.pending.set("p" + i, [t(), r.pick(["Read", ...WAITING])]);
  }
  f.lastSeen = r.chance(0.8) ? t() : null;
  return f;
}

/** A fold as agentRecordsOf leaves one: its closed spans in order, its
 * open span after them, and its last record no earlier than any of it. */
function realFold(r: Rand): AgentFold {
  const f = newAgentFold();
  let at = T0 - 3600 + r.int(0, 600);
  for (let i = r.int(0, 2); i > 0; i--) {
    const len = r.int(1, 120);
    f.work.push([at, at + len]);
    at += len + r.int(0, 120);
  }
  if (r.chance(0.7)) {
    const len = r.pick([0, 0, r.int(1, 120)]);
    f.spanState = [at, at + len];
    at += len;
  }
  for (let i = r.int(0, 2); i > 0; i--) {
    f.pending.set("p" + i, [at, r.pick(["Read", ...WAITING])]);
  }
  const touched = f.work.length > 0 || f.spanState[0] !== null;
  f.lastSeen = touched || r.chance(0.5) ? at + r.pick([0, r.int(1, 60)])
    : null;
  return f;
}

const N = 20000;

// ════════════════════════════════════════════════════════════════════════════
// The differential properties.
// ════════════════════════════════════════════════════════════════════════════

test("lifecycle draws the phase and mode agentState drew, for every " +
  "status, usage, wait and clock", () => {
  const r = rand(0x5eed);
  for (let i = 0; i < N; i++) {
    const raw = r.pick(STATUSES), now = T0 + r.int(-60, 60);
    const usage = randomUsage(r, now), waitingOn = r.chance(0.3);
    const lc = lifecycle(parseStatus(raw), usage, waitingOn, now);
    assert.deepEqual([lc.phase, lc.mode],
      oldAgentState(strOr(raw), usage, waitingOn, now),
      JSON.stringify({ raw, usage, waitingOn, now }));
  }
});

test("lifecycle is live where agentCells' clock ran, and ended where " +
  "the tree's ended was, a queued or unknown agent being neither", () => {
  const r = rand(0xa11e);
  for (let i = 0; i < N; i++) {
    const raw = r.pick(STATUSES), now = T0 + r.int(-60, 60);
    const usage = randomUsage(r, now), waitingOn = r.chance(0.3);
    const s = parseStatus(raw);
    const lc = lifecycle(s, usage, waitingOn, now);
    const why = JSON.stringify({ raw, usage, waitingOn, now });
    assert.equal(lc.live, oldLive(strOr(raw), usage, waitingOn, now), why);
    if (usage !== null && typeof usage === "object" && !Array.isArray(usage)) {
      assert.equal(lc.ended, oldEnded({ id: "a", status: raw }, usage as Dict,
        new Set(waitingOn ? ["a"] : []), now), why);
    }
    assert.ok(!(lc.live && lc.ended), why);
    if (s.kind === "pending" || s.kind === "unknown") {
      assert.deepEqual([lc.live, lc.ended], [false, false], why);
    }
  }
});

test("holdsParent and stopped are runningParents' and the " +
  "failed-or-killed tests", () => {
  for (const raw of STATUSES) {
    const s = parseStatus(raw);
    assert.equal(holdsParent(s), oldHoldsParent({ status: raw }), String(raw));
    assert.equal(stopped(s), oldStopped(strOr(raw)), String(raw));
    assert.equal(s.kind === "running", strOr(raw) === "running", String(raw));
  }
});

test("lifecycle's end is the tree's `last_seen ?? last_epoch`, and " +
  "stateSince's `pyOr` differed only on a last_seen of 0", () => {
  const r = rand(0xe4d);
  let differed = 0;
  for (let i = 0; i < N; i++) {
    const now = T0 + r.int(-60, 60);
    const usage = randomUsage(r, now);
    if (usage === null || typeof usage !== "object" || Array.isArray(usage)) {
      continue;
    }
    const u = usage as Dict;
    const { end } = lifecycle(parseStatus("completed"), u, false, now);
    const why = JSON.stringify(u);
    assert.equal(end, oldTreeEnd(u) ?? null, why);
    if (end !== oldSinceEnd(u)) {
      differed++;
      assert.equal(u.last_seen, 0, why);
    }
  }
  assert.ok(differed > 0, "the generator reaches a last_seen of 0");
});

test("agentStart is inboxTargets' start, and taskOf's but where a tool " +
  "call is pending in an open span that has not grown", () => {
  const r = rand(0x57a7);
  let differed = 0;
  for (let i = 0; i < N; i++) {
    const f = randomFold(r);
    const why = JSON.stringify({ work: f.work, span: f.spanState,
      pending: [...f.pending.values()], lastSeen: f.lastSeen });
    const got = agentStart(f);
    assert.equal(got, oldInboxStart(f), why);
    const was = oldTaskStart(f);
    if (got !== was) {
      differed++;
      // taskOf read the start off agentUsageOf's usage, where a pending
      // call nulls `open_at` and an open span of no length is no span:
      // such a span's start was left out.
      const [s0, s1] = f.spanState;
      assert.ok(f.pending.size > 0, why);
      assert.ok(s0 !== null && got === s0 && (was === null || was > s0), why);
      assert.ok(f.work.length > 0 || s1 === s0, why);
    }
  }
  assert.ok(differed > 0, "the generator reaches the open span left out");
  assert.equal(agentStart(null), oldInboxStart(null));
  assert.equal(agentStart(null), oldTaskStart(null));
});

test("on a fold as the records leave one, agentStart and taskOf's start " +
  "differ only for a lone open span of no length, a call pending in it " +
  "and a later record", () => {
  const r = rand(0xf01d);
  for (let i = 0; i < N; i++) {
    const f = realFold(r);
    const why = JSON.stringify({ work: f.work, span: f.spanState,
      pending: [...f.pending.values()], lastSeen: f.lastSeen });
    const got = agentStart(f), was = oldTaskStart(f);
    const lone = f.work.length === 0 && f.spanState[0] !== null &&
      f.spanState[1] === f.spanState[0] && f.pending.size > 0 &&
      f.lastSeen !== null && f.lastSeen > f.spanState[0];
    assert.equal(got !== was, lone, why);
  }
});

test("lifecycle's heldUntil is the ETA run-out for a completed agent and " +
  "null otherwise; etaRunOut agrees with etaLeft", () => {
  const r = rand(0x1c00);
  const edgeEtas: unknown[] = [
    null, undefined, [], [T0], [T0, 0], [T0, -10], [T0, 60], [T0, Infinity],
    [-Infinity, Infinity], [Infinity, 60], ["bad", 60], [T0, "bad"],
  ];
  for (const eta of edgeEtas) {
    const runOut = etaRunOut(eta);
    assert.equal(runOut !== null && runOut > T0 + 30,
      oldEtaLeft(eta, T0 + 30), JSON.stringify(eta));
  }
  for (let i = 0; i < N; i++) {
    const raw = r.pick(STATUSES);
    const s = parseStatus(raw);
    const now = T0 + r.int(-60, 60);
    const usage = randomUsage(r, now);
    const lc = lifecycle(s, usage, r.int(0, 1) === 1, now);
    const eta = ua(usage, "eta");
    const runOut = etaRunOut(eta);
    const expected = s.kind === "completed" ? runOut : null;
    assert.equal(lc.heldUntil, expected, JSON.stringify({ raw, eta }));
    assert.equal(runOut !== null && runOut > now,
      oldEtaLeft(eta, now), JSON.stringify({ eta, now }));
  }
});
