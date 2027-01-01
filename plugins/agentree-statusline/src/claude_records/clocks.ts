// Tool call spans, split model/tool clocks, live ETA extraction, and
// subagent working spans.

import { isDict, pyDig, pyGet, pyOr, pyTruthy } from "../py.ts";
import { firstMax, firstMin, printableText } from "../exact.ts";
import { cmpTuple, parseEtaSeconds, tsEpoch } from "../transcript_math.ts";
import type { Pending, Rec, Span } from "../transcript_math.ts";
import { endsTurn, isWork, turnStartText } from "./turns.ts";

// Tools whose result IS the user's answer, so their whole span is a person
// thinking rather than a machine working: taken out of 🔧 and given to 🚦.
// BY NAME, and only by name, because the name is the only thing in the
// transcript that says so; a permission prompt has the same shape and is
// not excluded.
const BLOCKING_TOOLS: ReadonlySet<string> =
  new Set(["AskUserQuestion", "ExitPlanMode"]);

// Tools whose span is ANOTHER AGENT's work: the thread that called one is
// waiting on the agent, not running a tool, and that agent's time is on its
// own row.  Both names, because Claude Code renamed Task to Agent and older
// transcripts still say Task.
const DELEGATING_TOOLS: ReadonlySet<string> =
  new Set(["Agent", "Task"]);

// What a thread's 🚦 takes out of its tool spans: a person answering, or
// another agent working.  Neither is this thread's machine doing anything.
export const WAITING_TOOLS: ReadonlySet<string> =
  new Set([...BLOCKING_TOOLS, ...DELEGATING_TOOLS]);

/** Fold one record into a running scan for (start, end) of every tool call.
 *
 * A tool's clock starts on the ASSISTANT record that asked for it and stops
 * on the `tool_result` that answers it, matched by `tool_use_id` — never by
 * adjacency: one assistant record can carry four `tool_use` blocks that run
 * at once and land in any order.  A result whose id names no call it has
 * seen is not counted, which is the right answer for a transcript that was
 * resumed mid-call.
 *
 * `pending` and `out` are the caller's, so one walk of a file can feed this
 * and the billing scan beside it.  `blocked` takes the SUBSET of `out`
 * whose tool is in WAITING_TOOLS — a subset and not a partition, so a
 * reader that wants the machine's tool time subtracts one union from the
 * other; see netToolSeconds. */
export function scanToolSpans(r: Rec, pending: Pending, out: Span[],
  blocked: Span[] | null = null): void {
  const t = tsEpoch(pyOr(pyGet(r, "timestamp"), ""));
  if (t === null) return;
  const blocks = pyDig(r, "message", "content");
  if (!Array.isArray(blocks)) return;
  for (const b of blocks) {
    if (!isDict(b)) continue;
    const kind = pyGet(b, "type");
    if (kind === "tool_use") {
      if (pyTruthy(pyGet(b, "id"))) {
        pending.set(printableText(pyGet(b, "id")),
          [t, printableText(pyOr(pyGet(b, "name"), ""))]);
      }
    } else if (kind === "tool_result") {
      const id = printableText(pyOr(pyGet(b, "tool_use_id"), ""));
      const hit = pending.get(id);
      pending.delete(id);
      if (hit !== undefined && t > hit[0]) {
        out.push([hit[0], t]);
        if (blocked !== null && WAITING_TOOLS.has(hit[1])) {
          blocked.push([hit[0], t]);
        }
      }
    }
  }
}

/** Every tool call in `records`, as (start, end).  See scanToolSpans. */
export function toolSpans(records: readonly Rec[],
  blocked: Span[] | null = null): Span[] {
  const pending: Pending = new Map();
  const out: Span[] = [];
  for (const r of records) scanToolSpans(r, pending, out, blocked);
  return out;
}

/** Run every tool call still waiting on its result on to `now`. */
export function openToolSpans(pending: Pending, now: number, tools: Span[],
  waiting: Span[]): void {
  for (const [t, name] of pending.values()) {
    if (now > t) {
      tools.push([t, now]);
      if (WAITING_TOOLS.has(name)) waiting.push([t, now]);
    }
  }
}

/** threadClock's 🤖 and 🔧, cut into one (model, tool) pair per cut. */
export function splitClock(work: readonly Span[], tools: readonly Span[],
  waiting: readonly Span[], cuts: readonly number[]): [number, number][] {
  const out: [number, number][] = cuts.map(() => [0.0, 0.0]);
  if (cuts.length === 0) return [];
  const ev: [number, number, number][] = [];
  [work, tools, waiting].forEach((spans, k) => {
    for (const [lo, hi] of spans) {
      if (hi > lo) ev.push([lo, k, 1], [hi, k, -1]);
    }
  });
  ev.sort(cmpTuple);
  const live = [0, 0, 0];
  let prev: number | null = null;
  let j = 0;
  for (const [t, k, d] of ev) {
    let lo = prev !== null ? prev : t;
    while (lo < t) {
      while (j < cuts.length - 1 && cuts[j] <= lo) j++;
      if (cuts[j] <= lo) break;
      const hi = firstMin([t, cuts[j]]);
      if (live[1] && !live[2]) out[j][1] += hi - lo;
      else if (live[0] && !live[1]) out[j][0] += hi - lo;
      lo = hi;
    }
    live[k] += d;
    prev = t;
  }
  return out;
}

/** (epoch, seconds left) off the LAST ETA report in `records`, or []. */
export function etaReport(records: readonly unknown[]): number[] {
  let last: number[] = [];
  for (const r of records) {
    if (!isDict(r) || pyGet(r, "type") !== "assistant") continue;
    const content = pyDig(r, "message", "content");
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (!isDict(block) || pyGet(block, "type") !== "text") continue;
      const secs = parseEtaSeconds(pyOr(pyGet(block, "text"), ""));
      const epoch = tsEpoch(pyOr(pyGet(r, "timestamp"), ""));
      if (secs !== null && epoch !== null) {
        last = [epoch, secs];
      }
    }
  }
  return last;
}

/** The tool a subagent hands its final report back with.  The call ends
 * the agent's run: Claude Code lists it completed once it is made. */
const HANDBACK_TOOL = "SubagentHandback";

/** True for an assistant record that calls HANDBACK_TOOL. */
function handsBack(r: Rec): boolean {
  if (pyGet(r, "type") !== "assistant") return false;
  const content = pyDig(r, "message", "content");
  return Array.isArray(content) && content.some((b) => isDict(b) &&
    pyGet(b, "type") === "tool_use" && pyGet(b, "name") === HANDBACK_TOOL);
}

/** liveEta's state for one thread: the report, whether the answer is done,
 * the last epoch, and the report's message id. */
export type EtaState = [number[], boolean, number | null, unknown];

/** A fresh `state` for liveEta: no report, not done, no stamp, no
 * message. */
export function newEtaState(): EtaState {
  return [[], false, null, null];
}

/** Fold one record into `state`, [eta, done, last epoch, report's message
 * id], for one thread.
 *
 * The ETA belongs to the answer it was written in: a new prompt clears it,
 * and so does the answer finishing — an assistant record that ends its
 * turn, with no work after it.
 *
 * Unless the message that ends the turn is the one that carries the
 * report.  That is an agent PARKING rather than finishing: it has ended
 * its turn to wait on a background task, and says in the same breath how
 * long it expects the rest to take.  A 0s in the message that ends the
 * turn is finishing, not parking; and one that ends without a line in its
 * last message reads as finished too.  A hand-back (handsBack) is a 0s
 * at its stamp: the line is read from the agent's own text only, so a
 * sign-off written into the report it hands back is never seen, and the
 * call ends the run whatever its last line said.  A message is split over
 * several records, one per block, so the test is on the message id.
 * `opens`, whether `r` opens a turn, is the caller's where it keeps a
 * turnOpens gate; else turnStartText's. */
export function liveEta(r: Rec, state: EtaState,
  opens: boolean | null = null): void {
  if (opens ?? (turnStartText(r) !== null)) {
    state[0] = [];
    state[1] = false;
    state[3] = null;
  } else if (isWork(r)) {
    let report = etaReport([r]);
    const at = tsEpoch(pyOr(pyGet(r, "timestamp"), ""));
    if (at !== null && handsBack(r)) report = [at, 0];
    const mid = pyDig(r, "message", "id") ?? null;
    if (report.length) {
      state[0] = report;
      state[3] = mid;
    }
    const parked = state[0].length > 0 && state[0][1] > 0 &&
      (report.length > 0 || (mid !== null && mid === state[3]));
    state[1] = endsTurn(r) && !parked;
  }
  const t = tsEpoch(pyOr(pyGet(r, "timestamp"), ""));
  if (t !== null) state[2] = t;
}

/** agentSpan's state: when the open span opened, and its last work. */
export type SpanState = [number | null, number | null];

/** Fold one record of an AGENT's file into its working spans.
 *
 * `state` is [opened at, last work], both null between spans; a span is
 * appended to `spans` as it closes, and the caller closes the last one —
 * see closeAgentSpan.  An agent's resumptions are not prompts, so an answer
 * that ENDS its turn closes the span, and whatever comes next opens the
 * following one; a prompt still closes and reopens it. */
export function agentSpan(r: Rec, state: SpanState, spans: Span[]): void {
  const t = tsEpoch(pyOr(pyGet(r, "timestamp"), ""));
  if (t === null) return;
  if (state[0] !== null && turnStartText(r) !== null) {
    closeAgentSpan(state, spans);
  }
  if (state[0] === null) {
    const type = pyGet(r, "type");
    if (type !== "user" && type !== "assistant") return;
    state[0] = state[1] = t;
  } else if (isWork(r)) {
    state[1] = firstMax([state[1]!, t]);
  }
  if (endsTurn(r)) closeAgentSpan(state, spans);
}

/** Append agentSpan's open span, if it has any length, and clear it. */
export function closeAgentSpan(state: SpanState, spans: Span[]): void {
  if (state[0] !== null && state[1]! > state[0]) {
    spans.push([state[0], state[1]!]);
  }
  state[0] = state[1] = null;
}
