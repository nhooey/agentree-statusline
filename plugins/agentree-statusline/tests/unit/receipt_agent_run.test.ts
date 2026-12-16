// A subagent's run as one row of the receipt's grid: its figures from its
// own file's records, priced as the panel prices the agent, and the run a
// task notification reports on.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { settings } from "../../src/formatting.ts";
import { CELLS } from "../../src/cells.ts";
import { _readAgentBytes, agentRecordsOf, newAgentFold, foldAgentBytes,
  tsEpochMs } from "../../src/claude_records.ts";
import type { AgentRec } from "../../src/claude_records.ts";
import { agentUsageOf } from "../../src/subagent_tasks.ts";
import {
  agentRunBilled, agentRunLines, agentRunName, agentRunRecords, agentRunRow,
  agentRunWindow, notifiedRun,
} from "../../src/receipt.ts";
import type { AgentRun, RunEnd } from "../../src/receipt.ts";
import { E_KIND_EXPLORE, E_PHASE_DONE } from "../../src/spec.ts";
import type { Span } from "../../src/spans.ts";
import type { Dict } from "../../src/py.ts";

const st = settings({});
const SUBAGENT = path.join(import.meta.dirname, "..", "..", "..", "..", "tests",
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

const at = (ts: string) => Date.parse(ts);
const LEAD = 5_000, LAG = 500;

test("a record's stamp to the millisecond, its fraction kept", () => {
  assert.equal(tsEpochMs("2026-08-16T01:00:30.123Z"),
    at("2026-08-16T01:00:30.123Z"));
  assert.equal(tsEpochMs("2026-08-16T01:00:30Z"), at("2026-08-16T01:00:30Z"));
  assert.equal(tsEpochMs("2026-08-16T01:00:30.5Z"),
    at("2026-08-16T01:00:30.500Z"));
  assert.equal(tsEpochMs("2026-08-16T01:00:30.x1Z"),
    at("2026-08-16T01:00:30Z"));
  assert.equal(tsEpochMs("not a stamp"), null);
  assert.equal(tsEpochMs(7), null);
});

test("a run's window: its duration before its end, less the lead but not " +
  "before the run before ended, to the lag past its end", () => {
  assert.deepEqual(agentRunWindow(100_000, 42_000, LEAD, LAG, null),
    [53_000, 100_500]);
  assert.deepEqual(agentRunWindow(100_000, 42_000, LEAD, LAG, 55_000),
    [55_000, 100_500]);
  // A run before that ended earlier than the lead reaches: no clip.
  assert.deepEqual(agentRunWindow(100_000, 42_000, LEAD, LAG, 10_000),
    [53_000, 100_500]);
  for (const ms of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.deepEqual(agentRunWindow(100_000, ms, LEAD, LAG, null),
      [95_000, 100_500], String(ms));
  }
});

test("a run continued with SendMessage bills only its own records", () => {
  const first = lines(prompt("2026-08-16T01:00:00Z", "Read the docs"),
    answer("q1", "2026-08-16T01:00:30Z", 400));
  const both = new Uint8Array([...first, ...lines(
    prompt("2026-08-16T01:10:00Z", "And the changelog"),
    answer("q2", "2026-08-16T01:10:20Z", 900))]);
  const p = "/s/subagents/agent-a1.jsonl";
  const twice = agentRecordsOf([[p, _readAgentBytes(both)]]);
  // Each run by its own window, whether the one before was filed or not.
  const end1 = at("2026-08-16T01:00:31Z");
  const run1 = agentRunWindow(end1, 31_000, LEAD, LAG, null);
  const run2 = agentRunWindow(at("2026-08-16T01:10:21Z"), 21_000, LEAD, LAG,
    null);
  assert.deepEqual(agentRunRecords(twice, agentRunWindow(
    at("2026-08-16T01:10:21Z"), 21_000, LEAD, LAG, end1)), agentRunRecords(
    twice, run2));
  assert.deepEqual(agentRunRecords(twice, run1).map((r) => r.request_id),
    ["q1"]);
  const second = agentRunRecords(twice, run2);
  assert.deepEqual(second.map((r) => r.request_id), ["q2"]);
  const row = agentRunRow(st, run(second), PLAN, null, null)!;
  const alone = agentRunRow(st, run(agentRecordsOf([[p, _readAgentBytes(
    lines(answer("q2", "2026-08-16T01:10:20Z", 900)))]])), PLAN, null,
  null)!;
  assert.deepEqual(row.cells.cost, alone.cells.cost);
  assert.deepEqual(row.cells.tok, alone.cells.tok);
});

test("a continuation that starts under a second after the run before " +
  "bills nothing into it, nor the run before into it", () => {
  const p = "/s/subagents/agent-a1.jsonl";
  // Run 1 ends at :31.000; SendMessage wakes it at :31.300, and its answer
  // comes at :31.900, the same second as run 1's end.
  const recs = agentRecordsOf([[p, _readAgentBytes(lines(
    answer("q1", "2026-08-16T01:00:30.400Z", 400),
    prompt("2026-08-16T01:00:31.300Z", "And the changelog"),
    answer("q2", "2026-08-16T01:00:31.900Z", 900)))]]);
  const end1 = at("2026-08-16T01:00:31.000Z");
  const end2 = at("2026-08-16T01:00:32.200Z");
  const ids = (w: readonly [number, number]) =>
    agentRunRecords(recs, w).map((r) => r.request_id);
  assert.deepEqual(ids(agentRunWindow(end1, 31_000, LEAD, LAG, null)),
    ["q1"]);
  assert.deepEqual(ids(agentRunWindow(end2, 900, LEAD, LAG, end1)), ["q2"]);
  // Not clipped at run 1's end, the lead would reach back into it.
  assert.deepEqual(ids(agentRunWindow(end2, 900, LEAD, LAG, null)),
    ["q1", "q2"]);
});

test("a run heard late still bills its first records: the lead reaches " +
  "back past the start its late end puts it at", () => {
  const p = "/s/subagents/agent-a1.jsonl";
  const recs = agentRecordsOf([[p, _readAgentBytes(lines(
    prompt("2026-08-16T01:00:00.000Z", "Read the docs"),
    answer("q1", "2026-08-16T01:00:00.700Z", 400),
    answer("q2", "2026-08-16T01:00:09.800Z", 900)))]]);
  // The run took 10s and ended at :10.000; turn.complete is heard 3s late.
  const late = agentRunWindow(at("2026-08-16T01:00:13.000Z"), 10_000, LEAD,
    LAG, null);
  assert.deepEqual(agentRunRecords(recs, late).map((r) => r.request_id),
    ["q1", "q2"]);
});

test("a run's window to the millisecond: its start excluded, its end " +
  "included, and a record with no stamp no run's", () => {
  const p = "/s/subagents/agent-a1.jsonl";
  const rec = agentRecordsOf([[p, _readAgentBytes(lines(
    answer("q1", "2026-08-16T01:00:30.400Z", 400)))]])[0];
  assert.equal(rec.ms, at("2026-08-16T01:00:30.400Z"));
  const window = [1_000, 2_000] as const;
  const stamped = (ms: number | null) => ({ ...rec, ms });
  assert.deepEqual(agentRunRecords([stamped(1_000), stamped(1_001),
    stamped(2_000), stamped(2_001), stamped(null)], window)
    .map((r) => r.ms), [1_001, 2_000]);
});

test("a run's records hold it all once their input adds up to its usage's," +
  " a first record's partial output notwithstanding", () => {
  const p = "/s/subagents/agent-a1.jsonl";
  // A request's first record, streamed, has 1 output token of its 400.
  const recs = agentRecordsOf([[p, _readAgentBytes(lines(
    answer("q1", "2026-08-16T01:00:30Z", 1),
    answer("q1", "2026-08-16T01:00:31Z", 400),
    answer("q2", "2026-08-16T01:00:40Z", 900)))]]);
  assert.equal(recs[0].out, 1);
  const usage = (requests: number) => ({ input_tokens: 10 * requests,
    cache_creation_input_tokens: 1000 * requests,
    cache_read_input_tokens: 9000 * requests });
  assert.equal(agentRunBilled(recs, usage(2)), true);
  assert.equal(agentRunBilled(recs.slice(0, 1), usage(2)), false);
  assert.equal(agentRunBilled(recs, usage(1)), true);
  assert.equal(agentRunBilled([], usage(0)), false);
});

test("🧩 ▴ is the weighted input cut to a whole token, as the panel's", () => {
  const p = "/s/subagents/agent-a1.jsonl";
  const rec = { ...agentRecordsOf([[p, _readAgentBytes(lines(
    answer("q1", "2026-08-16T01:00:30Z", 7)))]])[0], fresh: 999,
  cache_write: 0, cache_read: 9 };
  // 999.9 would draw as 1k.
  const row = agentRunRow(st, run([rec]), PLAN, null, null)!;
  assert.deepEqual(row.cells.tok, CELLS.tok(st, 999, 7));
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

const NEAR = 500, APART = 100;
const match = (runs: readonly RunEnd[], durationMs: number | undefined) =>
  notifiedRun(runs, durationMs, NEAR, APART);

test("a notification reports on the run its task's time ends, its task " +
  "begun by that run, or by one before it that the run was woken from", () => {
  // A session's agent, as its turn.completes and notifications gave it.
  // R1 ran from its spawn; R2 was woken by its own background task, and
  // its notification counts from the spawn; R3 was woken by SendMessage.
  const runs = [
    { endMs: at("2026-11-30T11:07:23.199Z"), durationMs: 1_191_400 },
    { endMs: at("2026-11-30T11:11:49.835Z"), durationMs: 215_057 },
    { endMs: at("2026-11-30T11:40:50.944Z"), durationMs: 1_188_894 },
  ];
  assert.equal(match(runs, 1_191_463), 0);
  assert.equal(match(runs, 1_458_036), 1);
  assert.equal(match(runs, 1_188_963), 2);
  // Before R3 is filed its notification fits no run: nothing, not R1's,
  // though their durations are 2.5s apart.
  assert.equal(match(runs.slice(0, 2), 1_188_963), -1);
  // R1 not filed (the option off, or before this version loaded): R2's
  // notification fits nothing, and R1's draws nothing.
  assert.equal(match(runs.slice(1), 1_458_036), -1);
  assert.equal(match(runs.slice(1), 1_191_463), -1);
});

test("a notification several runs fit is the one it puts nearest, none " +
  "where two are as near; none where no run fits or it has no duration",
() => {
  const runs = [{ endMs: 100_000, durationMs: 30_000 },
    { endMs: 200_000, durationMs: 30_400 }];
  // Each run fits each one's notification, 400ms apart: the nearer.
  assert.equal(match(runs, 30_063), 0);
  assert.equal(match(runs, 30_463), 1);
  // Nearest by duration would say run 2; its time ends neither run.
  assert.equal(match(runs, 60_000), -1);
  // A run of 31s never filed: its notification is not the 30s run's.
  assert.equal(match(runs.slice(0, 1), 31_063), -1);
  // Two runs of one length, back to back: either could be it.
  assert.equal(match([{ endMs: 10_000, durationMs: 5_000 },
    { endMs: 15_500, durationMs: 5_000 }], 5_000), -1);
  assert.equal(match([{ endMs: 10_000, durationMs: 5_000 },
    { endMs: 15_500, durationMs: 5_050 }], 5_000), -1);
  assert.equal(match([{ endMs: 1, durationMs: 5 }], undefined), -1);
  assert.equal(match(runs, Number.NaN), -1);
  assert.equal(match([], 5_000), -1);
  // A run with no end, as an earlier version filed it, fits nothing.
  assert.equal(match([{ endMs: Number.NaN, durationMs: 5_000 }], 5_000), -1);
});
