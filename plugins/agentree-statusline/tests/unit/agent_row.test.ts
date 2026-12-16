// agent_row.ts: an agent's state marks and its cells.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fm from "../../src/formatting.ts";
import * as ar from "../../src/agent_row.ts";
import type { Eta } from "../../src/agent_row.ts";
import {
  foldAgentBytes, newAgentFold, NO_LIMITS,
} from "../../src/claude_records.ts";
import { inheritEta } from "../../src/cells.ts";
import { agentUsageOf } from "../../src/subagent_tasks.ts";
import { lifecycle, parseStatus } from "../../src/agent_lifecycle.ts";
import { E_PHASE_PAUSE } from "../../src/spec.ts";

/** The row's (phase, mode) at `now`, else at the clock. */
function agentState(status: string, usage: unknown = null,
  waitingOn = false, now: number | null = null): [string, string] {
  const lc = lifecycle(parseStatus(status), usage, waitingOn,
    now ?? Date.now() / 1000);
  return [lc.phase, lc.mode];
}

/** Whether an agent is only waiting at `now`: live, and paused. */
function parked(status: string, eta: unknown, now: number,
  waitingOn = false, background: unknown = []): boolean {
  const lc = lifecycle(parseStatus(status), { eta, background }, waitingOn,
    now);
  return lc.live && lc.phase === E_PHASE_PAUSE;
}

test("a waiting agent is paused, on its shell, its Monitor, its agents, " +
  "or else on what it is held for", () => {
  const bg = (kinds: string[]) => ({ eta: [], pending: [],
    background: kinds.map((k, i) => ["b" + i, k]) });
  assert.deepEqual(agentState("waiting", bg(["bash"])), ["🟡", "💻"]);
  assert.deepEqual(agentState("waiting", bg(["monitor"])), ["🟡", "📡"]);
  assert.deepEqual(agentState("waiting", bg([]), true), ["🟡", "💤"]);
  assert.deepEqual(agentState("waiting", bg([])), ["🟡", "📋"]);
  assert.ok(parked("waiting", [], 1000, false, []));
});

test("a completed agent is parked on an ETA with time left, and finished " +
  "on its 0s sign-off", () => {
  assert.ok(parked("completed", [1000, 60], 1030, false, []));
  assert.ok(!parked("completed", [1000, 0], 1000, false, []));
  assert.ok(!parked("completed", [], 1000, false, []));
});

test("a completed agent's pause on its ETA ends when the ETA runs out, " +
  "unless a background task still holds it", () => {
  const NOW = 1786847000;
  const at = (eta: number[], kinds: string[] = []) => ({ eta, pending: [],
    background: kinds.map((k, i) => ["b" + i, k]) });
  const live = at([NOW - 60, 240]);
  assert.ok(parked("completed", live.eta, NOW, false, live.background));
  assert.deepEqual(agentState("completed", live, false, NOW),
    ["🟡", "⛳"]);
  const gone = at([NOW - 600, 240]);
  assert.ok(!parked("completed", gone.eta, NOW, false, gone.background));
  assert.deepEqual(agentState("completed", gone, false, NOW),
    ["⚫", "✅"]);
  const shell = at([NOW - 600, 240], ["bash"]);
  assert.ok(parked("completed", shell.eta, NOW, false, shell.background));
  assert.deepEqual(agentState("completed", shell, false, NOW),
    ["🟡", "💻"]);
  const zero = at([NOW - 60, 0]);
  assert.ok(!parked("completed", zero.eta, NOW, false, zero.background));
  assert.deepEqual(agentState("completed", zero, false, NOW),
    ["⚫", "✅"]);
});

test("an ended agent reads its ⛳ at its end: none for a sign-off at zero, " +
  "and an overrun frozen there, not growing, for one that did not", () => {
  const st = fm.settings({}, true, false, 5);
  const NOW = 1786847000;
  const fin = (own: number[], shown: Eta, at: number,
    status = "completed"): string => (ar.agentCells(st,
    { id: "f", status, startTime: (NOW - 600) * 1000 },
    { eta: own, last_epoch: NOW - 200 }, {}, {}, NO_LIMITS, at,
    shown).eta ?? []).map((s) => s.text).join("");
  assert.equal(fin([NOW - 300, 0], null, NOW), "");
  const late = fin([NOW - 400, 0], { at: NOW - 600, left: 280 }, NOW);
  assert.match(late, /^⛳ +\+2m$/u);
  assert.equal(fin([NOW - 400, 0], { at: NOW - 600, left: 280 }, NOW + 600),
    late);
  assert.match(fin([NOW - 500, 120], null, NOW + 600, "killed"),
    /^⛳ +\+3m$/u);
});

test("a SubagentHandback ends the agent as a 0s sign-off does; resumed, it " +
  "is live again; parked on a shell with time left, it stays parked", () => {
  const T0 = Date.parse("2026-08-16T01:00:00Z") / 1000;
  const at = (m: number) => `2026-08-16T01:${String(m).padStart(2, "0")}:00Z`;
  const ETA = "⛳ skills/coding-agent-usage-line-report-eta: ETA ";
  const user = (m: number) => ({ type: "user", timestamp: at(m),
    message: { content: "do a thing" } });
  const says = (m: number, text: string, stop?: string) => ({
    type: "assistant", timestamp: at(m), message: { id: `s${m}`,
      content: [{ type: "text", text }], stop_reason: stop } });
  const call = (m: number, id: string, name: string, input = {}) => ({
    type: "assistant", timestamp: at(m), message: { id: `c${m}`,
      content: [{ type: "tool_use", id, name, input }] } });
  const result = (m: number, id: string, extra = {}) => ({ type: "user",
    timestamp: at(m), message: { content: [{ type: "tool_result",
      tool_use_id: id }] }, ...extra });
  const usage = (recs: object[]) => {
    const fold = newAgentFold();
    foldAgentBytes(fold, new TextEncoder().encode(
      recs.map((r) => JSON.stringify(r) + "\n").join("")), true);
    return agentUsageOf(fold);
  };
  // Its last own report has ten minutes left; its 0s is in the report.
  const gave = [user(10), says(11, ETA + "10m"),
    call(12, "hb", "SubagentHandback", { message: "Report.\n" + ETA + "0s" }),
    result(12, "hb")];
  const k = usage(gave);
  assert.deepEqual(k.eta, [T0 + 12 * 60, 0]);
  assert.ok(!parked("completed", k.eta, T0 + 13 * 60, false,
    k.background));
  assert.deepEqual(agentState("completed", k, false, T0 + 13 * 60),
    ["⚫", "✅"]);
  const st = fm.settings({}, true, false, 5);
  assert.deepEqual(ar.agentCells(st, { id: "k", status: "completed",
    startTime: (T0 + 600) * 1000 }, k, {}, {}, NO_LIMITS, T0 + 3 * 3600)
    .eta ?? [], []);
  const l = usage([...gave, user(14), says(15, ETA + "5m")]);
  assert.deepEqual(l.eta, [T0 + 15 * 60, 300]);
  assert.equal(agentState("running", l)[0], "🟢");
  const m = usage([user(10), call(11, "t1", "Bash"),
    result(12, "t1", { toolUseResult: { backgroundTaskId: "sh1" } }),
    says(13, ETA + "10m", "end_turn")]);
  assert.deepEqual(m.eta, [T0 + 13 * 60, 600]);
  assert.deepEqual(m.background, [["sh1", "bash"]]);
  assert.ok(parked("completed", m.eta, T0 + 14 * 60, false,
    m.background));
  assert.equal(agentState("completed", m, false, T0 + 14 * 60)[0], "🟡");
});

test("an ∞ report reads ∞, never counted down or over, and parks the " +
  "agent", () => {
  const st = fm.settings({}, true, false, 5);
  const NOW = 1786847000;
  const own = [NOW - 600, Infinity];
  const cell = (status: string, at: number): string => (ar.agentCells(st,
    { id: "w", status, startTime: (NOW - 900) * 1000 },
    { eta: own, last_epoch: NOW - 600 }, {}, {}, NO_LIMITS, at)
    .eta ?? []).map((s) => s.text).join("");
  for (const at of [NOW, NOW + 86400]) {
    assert.match(cell("running", at), /^⛳ +∞$/u);
    assert.match(cell("completed", at), /^⛳ +∞$/u);
  }
  assert.ok(parked("completed", own, NOW + 86400, false, []));
  assert.deepEqual(agentState("completed", { eta: own, pending: [],
    background: [] }, false, NOW + 86400), ["🟡", "⛳"]);
});

test("an ended agent draws no ∞: killed, failed, or completed with " +
  "nothing left to wait on", () => {
  const st = fm.settings({}, true, false, 5);
  const NOW = 1786847000;
  const cell = (status: string, own: number[], shown: Eta):
    string => (ar.agentCells(st,
    { id: "e", status, startTime: (NOW - 900) * 1000 },
    { eta: own, last_epoch: NOW - 600 }, {}, {}, NO_LIMITS, NOW,
    shown).eta ?? []).map((s) => s.text).join("");
  for (const status of ["killed", "failed"]) {
    assert.equal(cell(status, [NOW - 600, Infinity], null), "", status);
  }
  // Signed off itself, with a stale ∞ from below and no agent it waits on.
  assert.equal(cell("completed", [NOW - 600, 0],
    { at: NOW - 900, left: Infinity }), "");
  // A finite overrun on an ended row still stays, frozen.
  assert.match(cell("killed", [NOW - 840, 60], null), /^⛳ +\+3m$/u);
});

test("a parent reads ∞ while an agent it waits on does", () => {
  const NOW = 1786847000;
  const task = (id: string) => ({ id, status: "running",
    startTime: (NOW - 900) * 1000 });
  const etas = ar.inheritedEtas([
    [task("p"), { eta: [NOW - 60, 300] }, {}, {}],
    [task("q"), { eta: [] }, {}, {}],
    [task("c"), { eta: [NOW - 30, Infinity] }, { parentAgentId: "p" }, {}],
    [task("d"), { eta: [NOW - 30, Infinity] }, { parentAgentId: "q" }, {}],
  ]);
  for (const id of ["p", "q"]) {
    const r = etas.get(id)!;
    assert.ok(Number.isFinite(r.at), id);
    assert.equal(r.left, Infinity, id);
  }
  // With no start and no report of its own, still an epoch to count from.
  const r = inheritEta(null, [Infinity], null)!;
  assert.ok(Number.isFinite(r.at));
  assert.equal(r.left, Infinity);
});
