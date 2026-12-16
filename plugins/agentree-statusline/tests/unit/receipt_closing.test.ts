// Which turns Claude Code closes with no line, and the answer the receipt
// then draws under (closingLine).
import { test } from "node:test";
import assert from "node:assert/strict";
import { answerText, closingLine, stampStep, turnKey } from "../../src/receipt.ts";
import type { StampStep, TurnEnd } from "../../src/receipt.ts";
import type { Turn } from "../../src/claude_records.ts";

const done = (durationMs: number, agents = 0, extra = {}) => ({
  type: "system", subtype: "turn_duration", durationMs,
  ...agents ? { pendingBackgroundAgentCount: agents } : {}, ...extra });
const said = (text: string) => ({ type: "assistant",
  message: { content: [{ type: "text", text }] } });
const typed = { type: "user", message: { content: "Go on." },
  origin: { kind: "human" } };
const notice = { type: "user", message: { content: "<task-notification>" },
  origin: { kind: "task-notification" }, promptSource: "system" };

test("a notification's turn waiting on as many agents as the last has no line", () => {
  const recs = [typed, said("Started."), done(1000, 1), notice,
    said("Still"), said("Still running."), done(2000, 1)];
  assert.deepEqual(closingLine(recs, 2000),
    { hidden: true, answer: "Still running." });
  assert.deepEqual(closingLine(recs, 1000),
    { hidden: false, answer: "Started." });
});

test("a prompt the person sent between them brings the line back", () => {
  for (const between of [typed, { type: "attachment", attachment: {
    type: "queued_command", commandMode: "prompt" } }]) {
    const recs = [done(1000, 1), between, said("Ok."), done(2000, 1)];
    assert.equal(closingLine(recs, 2000)?.hidden, false);
  }
  const queuedNotice = { type: "attachment", attachment: {
    type: "queued_command", commandMode: "task-notification" } };
  assert.equal(closingLine([done(1000, 1), queuedNotice, said("Ok."),
    done(2000, 1)], 2000)?.hidden, true);
});

test("no agents waiting, another count, a budget or hidden messages keep the line", () => {
  const after = (d: object) => closingLine([done(1000, 1), notice,
    said("Ok."), d], 2000)?.hidden;
  assert.equal(after(done(2000)), false);
  assert.equal(after(done(2000, 2)), false);
  assert.equal(after(done(2000, 1, { budgetLimit: 5 })), false);
  assert.equal(after(done(2000, 1, { briefHiddenCount: 3 })), false);
  assert.equal(closingLine([notice, said("Ok.")], 2000), null);
});

test("an agent's records are not the turn's", () => {
  const recs = [done(1000, 1), notice, said("Ok."),
    { ...said("Kid."), isSidechain: true },
    { ...done(1500, 1), isSidechain: true }, done(2000, 1)];
  assert.deepEqual(closingLine(recs, 2000), { hidden: true, answer: "Ok." });
});

test("an answer matches its row whatever its whitespace", () => {
  assert.equal(answerText("  Still\n\n  running. "), "Still running.");
});

function makeTurn(
  over: { prompt_id?: string; turn_index?: number | null; calls?: number } = {},
): Turn {
  return {
    ts: "2026-08-16T02:20:00Z", text: "hi", prompt_id: "p1", turn_index: 1,
    fresh: 0, cache_write: 0, cache_read: 0, out: 0, ctx: 0, calls: 0,
    dur_s: 0, dctx: null, usd_in: 0, usd_out: 0, usd_cr: 0, usd_cw: 0,
    reported: false, parts: [], agent_calls: 0, agent_ids: [],
    tool_s: 0, blocked_s: 0, agent_model_s: 0, agent_tool_s: 0,
    lines_added: 0, lines_removed: 0, eta: [], compact: false, agent: false,
    agent_id: "", agent_name: "",
    ...over,
  };
}

test("stampStep: polling decisions across turns fixtures", () => {
  const unbilled = [makeTurn({ prompt_id: "p1", calls: 0 })];
  const billed1 = [makeTurn({ prompt_id: "p1", calls: 1 })];
  const billed2 = [makeTurn({ prompt_id: "p1", calls: 2 })];
  const replaced = [
    makeTurn({ prompt_id: "p1", turn_index: 1, calls: 0 }),
    makeTurn({ prompt_id: "p2", turn_index: 1, calls: 0 }),
  ];
  const key1 = turnKey(billed1);
  const key2 = turnKey(billed2);

  const cases: readonly {
    readonly name: string;
    readonly turns: readonly Turn[];
    readonly prompt: string;
    readonly end: TurnEnd | null;
    readonly last: string;
    readonly late: boolean;
    readonly want: StampStep;
  }[] = [
    {
      name: "not billed yet waits with empty key",
      turns: unbilled, prompt: "p1", end: null, last: "", late: false,
      want: { kind: "wait", key: "" },
    },
    {
      name: "billed once waits with its key for a confirming read",
      turns: billed1, prompt: "p1", end: null, last: "", late: false,
      want: { kind: "wait", key: key1 },
    },
    {
      name: "billed twice with different call counts waits with the newer key",
      turns: billed2, prompt: "p1", end: null, last: key1, late: false,
      want: { kind: "wait", key: key2 },
    },
    {
      name: "billed twice alike stamps",
      turns: billed1, prompt: "p1", end: null, last: key1, late: false,
      want: { kind: "stamp", key: key1 },
    },
    {
      name: "billed nothing: interrupted",
      turns: unbilled, prompt: "p1", end: { reason: "aborted", usage: false },
      last: "", late: false,
      want: { kind: "skip", why: "interrupted" },
    },
    {
      name: "billed nothing: API error",
      turns: unbilled, prompt: "p1", end: { reason: "error", usage: false },
      last: "", late: false,
      want: { kind: "skip", why: "an API error" },
    },
    {
      name: "billed nothing: replaced in same turn slot",
      turns: replaced, prompt: "p1", end: null, last: "", late: false,
      want: { kind: "skip", why: "replaced" },
    },
    {
      name: "deadline reached with a billed key stamps it",
      turns: billed1, prompt: "p1", end: null, last: "", late: true,
      want: { kind: "stamp", key: key1 },
    },
    {
      name: "deadline reached without a billed key skips as late",
      turns: unbilled, prompt: "p1", end: null, last: "", late: true,
      want: { kind: "skip", why: "late" },
    },
  ];

  for (const c of cases) {
    assert.deepEqual(
      stampStep(c.turns, c.prompt, c.end, c.last, c.late),
      c.want,
      c.name,
    );
  }
});
