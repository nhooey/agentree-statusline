// A subagent's run as one row of the receipt's grid: its figures from its
// own file's records, priced as the panel prices the agent, and the run a
// task notification reports on.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { settings } from "../src/formatting.ts";
import { CELLS } from "../src/cells.ts";
import { _readAgentBytes, agentRecordsOf, newAgentFold, foldAgentBytes }
  from "../src/claude_records.ts";
import type { AgentRec } from "../src/claude_records.ts";
import { agentUsageOf } from "../src/subagent_tasks.ts";
import {
  agentRunEnd, agentRunLines, agentRunName, agentRunRecords, agentRunRow,
  notifiedRun,
} from "../src/receipt.ts";
import type { AgentRun } from "../src/receipt.ts";
import { E_KIND_EXPLORE, E_PHASE_DONE } from "../src/spec.ts";
import type { Span } from "../src/spans.ts";
import type { Dict } from "../src/py.ts";

const st = settings({});
const SUBAGENT = path.join(import.meta.dirname, "..", "..", "tests",
  "fixtures", "transcripts", "subagent");
const PLAN = { session_pct: "41", weekly_pct: "63" };
const NO_PLAN = { session_pct: "", weekly_pct: "" };
const text = (spans: readonly Span[]) => spans.map((s) => s.text).join("");

/** A fixture agent's file: its records (agentRecordsOf), its sidecar and
 * the panel's usage of it (agentUsageOf). */
function fixture(session: string, id: string) {
  const file = path.join(SUBAGENT, session, "subagents", `agent-${id}`);
  const bytes = fs.readFileSync(file + ".jsonl");
  const meta = JSON.parse(fs.readFileSync(file + ".meta.json", "utf8")) as
    Dict;
  const fold = newAgentFold();
  foldAgentBytes(fold, bytes, true);
  return { meta, usage: agentUsageOf(fold),
    records: agentRecordsOf([[file + ".jsonl", _readAgentBytes(bytes)]]) };
}

/** An agent file's bytes, one record a line. */
const lines = (...recs: object[]) => new TextEncoder().encode(
  recs.map((r) => JSON.stringify(r) + "\n").join(""));

/** A billed request of an agent's, at `ts`, its answer ended. */
const answer = (id: string, ts: string, out: number) => ({
  isSidechain: true, requestId: id, timestamp: ts, type: "assistant",
  message: { id, model: "claude-opus-5", stop_reason: "end_turn",
    content: [{ type: "text", text: "done" }],
    usage: { input_tokens: 10, cache_creation_input_tokens: 1000,
      cache_read_input_tokens: 9000, output_tokens: out } } });
const prompt = (ts: string, content: string) => ({ isSidechain: true,
  message: { content }, promptId: "p1", timestamp: ts, type: "user" });

/** A run of `records` that took `ms`. */
const run = (records: readonly AgentRec[], ms = 42_000,
  meta: Dict | null = { agentType: "Explore", description: "Read the docs" }):
  AgentRun => ({ id: "a1", meta, records, durationMs: ms });

test("a fixture agent's row is billed as the panel bills the agent", () => {
  for (const [session, id] of [["01-mixed", "d1"], ["01-mixed", "r1"],
    ["02-parked", "p1"], ["03-tree", "g1"]]) {
    const f = fixture(session, id);
    const row = agentRunRow(st, run(f.records, 42_000, f.meta), PLAN, null,
      null)!;
    const where = session + "/" + id;
    assert.equal(row.scope, "agent", where);
    assert.deepEqual(row.cells.cost, CELLS.cost(st, f.usage.cost as number),
      where);
    assert.deepEqual(row.cells.cache, CELLS.cache(st, f.usage.cache_pct),
      where);
    assert.deepEqual(text(row.cells.tok), text(CELLS.tok(st,
      f.usage.tok_up, f.usage.tok_down)), where);
    assert.deepEqual(row.cells.diff, CELLS.diff(st, f.usage.lines_added,
      f.usage.lines_removed), where);
    assert.deepEqual(row.cells.clock, CELLS.clock(st, 42), where);
  }
});

test("its label is the kind, 🏁 and the name the panel gives it", () => {
  const f = fixture("01-mixed", "d1");
  const row = agentRunRow(st, run(f.records, 42_000, f.meta), PLAN, null,
    null)!;
  const label = row.label.map((p) => text(p.spans)).join("");
  assert.ok(label.startsWith(E_KIND_EXPLORE + " " + E_PHASE_DONE), label);
  // d1's sidecar has no description: its type names it.
  assert.ok(label.trimEnd().endsWith("Explore"), label);
});

test("an agent's name: its description, else its type, else its id", () => {
  assert.equal(agentRunName("a1", { description: " Read the docs ",
    agentType: "Explore" }), "Read the docs");
  assert.equal(agentRunName("a1", { description: "  ", agentType: "Plan" }),
    "Plan");
  assert.equal(agentRunName("a1", { description: 7 }), "a1");
  assert.equal(agentRunName("a1", null), "a1");
});

test("a run that billed nothing has no row", () => {
  assert.equal(agentRunRow(st, run([]), PLAN, null, null), null);
  assert.deepEqual(agentRunLines(st, null, 150, []), []);
});

test("a run continued with SendMessage bills only its own records", () => {
  const first = lines(prompt("2026-08-16T01:00:00Z", "Read the docs"),
    answer("q1", "2026-08-16T01:00:30Z", 400));
  const both = new Uint8Array([...first, ...lines(
    prompt("2026-08-16T01:10:00Z", "And the changelog"),
    answer("q2", "2026-08-16T01:10:20Z", 900))]);
  const p = "/s/subagents/agent-a1.jsonl";
  const once = agentRecordsOf([[p, _readAgentBytes(first)]]);
  const twice = agentRecordsOf([[p, _readAgentBytes(both)]]);
  const end1 = agentRunEnd(agentRunRecords(once, 0), 0);
  assert.equal(end1, first.length);
  const second = agentRunRecords(twice, end1);
  assert.deepEqual(second.map((r) => r.request_id), ["q2"]);
  assert.equal(agentRunEnd(second, end1), both.length);
  // A run with no record of its own ends where the one before did.
  assert.equal(agentRunEnd([], end1), end1);
  const row = agentRunRow(st, run(second), PLAN, null, null)!;
  const alone = agentRunRow(st, run(agentRecordsOf([[p, _readAgentBytes(
    lines(answer("q2", "2026-08-16T01:10:20Z", 900)))]])), PLAN, null,
  null)!;
  assert.deepEqual(row.cells.cost, alone.cells.cost);
  assert.deepEqual(row.cells.tok, alone.cells.tok);
});

test("a request written twice is billed once, its first record kept", () => {
  const p = "/s/subagents/agent-a1.jsonl";
  const once = agentRecordsOf([[p, _readAgentBytes(lines(
    answer("q1", "2026-08-16T01:00:30Z", 400)))]]);
  const twice = agentRecordsOf([[p, _readAgentBytes(lines(
    answer("q1", "2026-08-16T01:00:30Z", 400),
    answer("q1", "2026-08-16T01:00:31Z", 450)))]]);
  assert.deepEqual(agentRunRow(st, run(twice), PLAN, null, null)!.cells,
    agentRunRow(st, run(once), PLAN, null, null)!.cells);
});

test("no ⌛ for a duration that is not a positive number, the split " +
  "against the model's and the tools' seconds", () => {
  const recs = fixture("01-mixed", "d1").records;
  for (const ms of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
    const row = agentRunRow(st, run(recs, ms), PLAN, null, null)!;
    assert.deepEqual(row.cells.clock, [], String(ms));
    const m = recs.reduce((s, r) => s + r.model_s, 0);
    const t = recs.reduce((s, r) => s + r.tool_s, 0);
    assert.deepEqual(row.cells.split, CELLS.split(st, m + t, m, t),
      String(ms));
  }
});

test("the plan cells: blank with no reading, ? with no calibration, and " +
  "the run's dollars over a percent's with one", () => {
  const recs = fixture("01-mixed", "d1").records;
  const none = agentRunRow(st, run(recs), NO_PLAN, null, null)!;
  assert.deepEqual([none.cells.five, none.cells.week], [[], []]);
  const unknown = agentRunRow(st, run(recs), PLAN, null, null)!;
  assert.deepEqual(unknown.cells.five, CELLS.five(st, "41", null));
  assert.deepEqual(unknown.cells.week, CELLS.week(st, "63", null));
  const usd = fixture("01-mixed", "d1").usage.cost as number;
  const known = agentRunRow(st, run(recs), PLAN, { sess: 0.5, week: 4 },
    {})!;
  assert.deepEqual(known.cells.five, CELLS.five(st, "41", usd / 0.5));
  assert.deepEqual(known.cells.week, CELLS.week(st, "63", usd / 4));
});

test("drawn, the row is dim, inset, and gone under a hidden agent scope",
  () => {
    const row = agentRunRow(st, run(fixture("01-mixed", "d1").records), PLAN,
      null, null);
    const drawn = agentRunLines(st, row, 150, [], 2);
    assert.equal(drawn.length, 1);
    assert.equal(drawn[0][0].text, "  ");
    assert.ok(drawn[0].every((s) => s.dim));
    assert.deepEqual(agentRunLines(st, row, 150, ["agent"], 2), []);
    assert.ok(!text(agentRunLines(st, row, 150, ["agent.cost"])[0])
      .includes(CELLS.cost(st, 1)[0].text));
  });

test("a notification reports on the run its duration is nearest", () => {
  const runs = [{ durationMs: 42_000 }, { durationMs: 9_000 },
    { durationMs: 60_000 }];
  assert.equal(notifiedRun(runs, 42_350), 0);
  assert.equal(notifiedRun(runs, 8_700), 1);
  assert.equal(notifiedRun(runs, 1e9), 2);
  // Halfway between two: the earlier.
  assert.equal(notifiedRun(runs, 25_500), 0);
  // With no duration, only an agent's one run is known to be it.
  assert.equal(notifiedRun([{ durationMs: 5 }], undefined), 0);
  assert.equal(notifiedRun(runs, undefined), -1);
  assert.equal(notifiedRun(runs, Number.NaN), -1);
  assert.equal(notifiedRun([], 5_000), -1);
});
