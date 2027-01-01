// Subagent inbox message send/delivery scanning and waiting-count tallying.

import { isDict, pyGet, pyOr, pyTruthy } from "../py.ts";
import { UNICODE_SPACE } from "../exact.ts";
import { cmpTuple, tsEpoch } from "../transcript_math.ts";
import type { Rec } from "../transcript_math.ts";
import { DECODE_REPLACE } from "./decode.ts";

// What SendMessage answers when the agent it names is busy: the message
// waits in that agent's inbox until its next tool round, and Claude Code's
// panel counts it on the agent's row as "1 queued".  The payload the panel
// hands the subagent status line carries no such count, so inboxCounts
// rebuilds it from the two ends.  Its \S is the complement of
// UNICODE_SPACE.
const SEND_QUEUED_RE = new RegExp(
  `queued for delivery to ([^${UNICODE_SPACE}]+) at its next tool round`, "u");
export const SEND_QUEUED_MARK = new TextEncoder()
  .encode("queued for delivery to");
// The origins inboxDelivery counts: tighter than `"queued_command"`, which
// every task notification carries too, and the value alone, so the search
// holds whether or not the JSON is spaced.
export const INBOX_MARKS: readonly Uint8Array[] =
  ['"coordinator"', '"peer"'].map((m) => new TextEncoder().encode(m));

/** The agent id a SendMessage result says its message is waiting for, or
 * "". */
export function queuedSend(r: Rec): string {
  const res = pyGet(r, "toolUseResult");
  const msg = isDict(res) ? pyGet(res, "message") : null;
  const m = typeof msg === "string" ? SEND_QUEUED_RE.exec(msg) : null;
  return m ? m[1] : "";
}

/** True for a SendMessage delivery taken off this agent's inbox.
 *
 * Written in the agent's own file as a `queued_command` attachment or a
 * `type: user` record, whose `origin` says who sent it: `coordinator` for
 * the main thread and `peer` for another agent.  A peer message marked
 * `handback` is a subagent's final report, not a send. */
export function inboxDelivery(r: Rec): boolean {
  const a = pyGet(r, "attachment");
  let o: unknown;
  if (isDict(a) && pyGet(a, "type") === "queued_command") {
    o = pyGet(a, "origin");
  }
  else if (pyGet(r, "type") === "user") o = pyGet(r, "origin");
  else return false;
  if (!isDict(o)) return false;
  const kind = pyGet(o, "kind");
  return kind === "coordinator" ||
    (kind === "peer" && !pyTruthy(pyGet(o, "handback")));
}

/** Where `mark` next occurs in `data` at or after `from`, else -1. */
function findBytes(data: Uint8Array, mark: Uint8Array, from: number): number {
  // Node's Buffer#indexOf, which the plugin does not have: each place the
  // mark's first byte occurs, checked in full.
  if (mark.length === 0) return Math.min(from, data.length);
  const last = data.length - mark.length;
  for (let i = data.indexOf(mark[0], from); i >= 0 && i <= last;
    i = data.indexOf(mark[0], i + 1)) {
    let j = 1;
    while (j < mark.length && data[i + j] === mark[j]) j++;
    if (j === mark.length) return i;
  }
  return -1;
}

/** Parse only the lines of `data` that hold one of `marks`, in file order.
 *
 * For a scan of the main transcript on every panel tick, where _records
 * would parse a file that can run to 200MB to find a handful of lines: a
 * byte search finds them in a fifth of a second.  A line that will not
 * parse is skipped, as _records skips it. */
export function markedRecordsOf(data: Uint8Array,
  marks: readonly Uint8Array[]): Rec[] {
  const starts = new Set<number>();
  for (const mark of marks) {
    let i = findBytes(data, mark, 0);
    while (i >= 0) {
      starts.add(i > 0 ? data.lastIndexOf(10, i - 1) + 1 : 0);
      const e = data.indexOf(10, i);
      i = e >= 0 ? findBytes(data, mark, e) : -1;
    }
  }
  const out: Rec[] = [];
  for (const s of [...starts].sort((a, b) => a - b)) {
    const e = data.indexOf(10, s);
    try {
      const r: unknown = JSON.parse(DECODE_REPLACE.decode(
        data.subarray(s, e >= 0 ? e : data.length)));
      if (isDict(r)) out.push(r);
    } catch {
      continue;
    }
  }
  return out;
}

/** [epoch, target id] for each message `data`, whole lines of a file,
 * queued for an agent. */
export function inboxSendsOf(data: Uint8Array): [number, string][] {
  const out: [number, string][] = [];
  for (const r of markedRecordsOf(data, [SEND_QUEUED_MARK])) {
    const t = tsEpoch(pyOr(pyGet(r, "timestamp"), "")), target = queuedSend(r);
    if (t !== null && target) out.push([t, target]);
  }
  return out;
}

/** The epoch of each SendMessage delivery in `data`, whole lines of an
 * agent's file. */
export function inboxDeliveriesOf(data: Uint8Array): number[] {
  return markedRecordsOf(data, INBOX_MARKS).filter(inboxDelivery)
    .map((r) => tsEpoch(pyOr(pyGet(r, "timestamp"), "")))
    .filter((t): t is number => t !== null);
}

/** The waiting count of each agent `sent` names, from the epochs of its
 * sends and of the deliveries in its file, `delivered(agent id)`.  A send
 * raises the count, a delivery lowers it, and the count never goes below
 * zero; agents with none waiting are left out. */
export function inboxTally(sent: ReadonlyMap<string, number[]>,
  delivered: (aid: string) => number[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const [aid, times] of sent) {
    // A send and its delivery stamped alike: the send first.
    const events: [number, number, number][] = [
      ...times.map((t): [number, number, number] => [t, 0, 1]),
      ...delivered(aid).map((t): [number, number, number] => [t, 1, -1])];
    events.sort(cmpTuple);
    let n = 0;
    for (const [, , step] of events) n = Math.max(0, n + step);
    if (n) out.set(aid, n);
  }
  return out;
}
