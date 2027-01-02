// Turn boundary classification, prompt/command opener labels, compaction
// summary sizing, and structured-patch line diff counting.

import { isDict, pyDig, pyGet, pyHas, pyOr, pyTruthy } from "../py.ts";
import { charLen, printableText, stripSpace, UNICODE_SPACE } from "../exact.ts";
import type { Rec } from "../transcript_math.ts";

/** True for an assistant record that ends its answer. */
export function endsTurn(r: Rec): boolean {
  return pyGet(r, "type") === "assistant" &&
    pyDig(r, "message", "stop_reason") === "end_turn";
}

/** True for a record that OPENS a turn — the unit the cost line reports.
 *
 * A prompt the user typed is one.  A message DELIVERED to an idle session,
 * which Claude Code writes as `type: user` with `promptSource: "system"`,
 * is the other: a task notification, a message from another session, an
 * idle notice, the usage limit resetting.  The session answers each of
 * them as it answers a typed prompt, and bills it the same way.
 *
 * Excluded: isCompactSummary; strings opening with '<' on the typed
 * branch (tool results, system reminders, and the records of a command
 * Claude Code runs itself: <command-name>, <local-command-stdout>), but
 * for a slash command the model answers, which opens with
 * <command-message> (COMMAND_LEAD) and opens a turn; and isMeta on a typed
 * record.
 * promptSource "queued", a prompt typed while the assistant was busy, opens
 * one on the typed branch's terms: newer Claude Code writes its queue
 * removal with no content, so queuedText finds nothing there.  An absent
 * promptSource counts as typed, so transcripts from before the field still
 * segment, and the typed branch takes every source a person's prompt comes
 * from (PROMPT_SOURCES), the SDK's and an accepted suggestion's among them.
 * A prompt with an image pasted in is a list of blocks; promptText reads
 * it.  Whether the turn is already open is turnOpens's to say. */
export function opensTurn(r: Rec): boolean {
  if (pyGet(r, "type") !== "user" || pyGet(r, "userType") !== "external" ||
    pyTruthy(pyGet(r, "isCompactSummary"))) {
    return false;
  }
  const c = promptText(r);
  if (c === null) return false;
  if (pyGet(r, "promptSource") === "system") return true;
  const source = pyHas(r, "promptSource") ? pyGet(r, "promptSource") : "typed";
  return !pyTruthy(pyGet(r, "isMeta")) && PROMPT_SOURCES.includes(source) &&
    (!c.startsWith("<") || c.startsWith(COMMAND_LEAD));
}

// How a slash command the model answers is written: a typed record opening
// with this tag, then the command's name and arguments, and an isMeta
// record after it with what the command expands to.  A command Claude Code
// runs itself (/login, /config, /reload-plugins, /compact) opens with
// <command-name> instead, or is a <local-command-stdout>, and gets no reply.
const COMMAND_LEAD = "<command-message>";

// The promptSource values of a prompt a person sent: typed while idle,
// typed while busy and handed over from the queue, sent through the SDK,
// and a suggestion accepted.  "system" is the other value, a message
// delivered.
const PROMPT_SOURCES: readonly unknown[] =
  ["typed", "queued", "sdk", "suggestion_accepted"];

/** A user record's prompt text, or null where it has none: the content as
 * a string, or for a prompt with an image pasted in, its text blocks
 * joined.  A tool result is a list too, of other blocks and with no
 * promptSource, which a prompt always carries where its content is a
 * list. */
function promptText(r: Rec): string | null {
  let c = pyDig(r, "message", "content");
  if (Array.isArray(c)) {
    if (pyGet(r, "promptSource") === null || c.length === 0 ||
      !c.every((b) => isDict(b) &&
        (pyGet(b, "type") === "text" || pyGet(b, "type") === "image"))) {
      return null;
    }
    c = c.filter((b) => pyGet(b, "type") === "text" &&
      typeof pyGet(b, "text") === "string")
      .map((b) => pyGet(b, "text") as string).join("\n");
  }
  return typeof c === "string" && c.length > 0 ? c : null;
}

// Every enqueue is matched by exactly one of these, so each takes one
// message off the queue.  "remove" and "dequeue" hand it to the model;
// "popAll" is the queue pulled back into the editor, its text sent again
// later, if at all, as a new enqueue or prompt, so QUEUE_HANDED leaves it
// out.
const QUEUE_DELIVERED: readonly unknown[] =
  ["remove", "dequeue", "popAll"];
const QUEUE_HANDED: readonly unknown[] = ["remove", "dequeue"];

/** The prompt a `queue-operation` record delivered, or null.
 *
 * A message typed while the assistant is working left, in older
 * transcripts, no `type: user` record, only an enqueue when it was typed
 * and a removal, with the text, when it was handed to the model; newer ones
 * write a bare `dequeue` and a promptSource "queued" record, which
 * opensTurn takes.  The removal is the boundary: the enqueue is stamped
 * when the message was TYPED, which can be minutes before the assistant was
 * free to read it.  Typed-only: machinery riding the same queue opens with
 * '<', and is refused. */
export function queuedText(r: Rec): string | null {
  if (pyGet(r, "type") !== "queue-operation") return null;
  // Text pulled back into the editor was never answered; read as a
  // delivery, it would open a turn holding the old text.
  if (!QUEUE_HANDED.includes(pyGet(r, "operation"))) return null;
  // A message handed over while the answer runs is the same turn.
  if (pyGet(r, "reason") === "absorbed_mid_turn") return null;
  const c = pyGet(r, "content");
  return typeof c === "string" && c.length > 0 && !c.startsWith("<")
    ? c : null;
}

/** +1 for a message put on this thread's queue, -1 for one handed over.
 * The running sum, never below zero, is how many messages are waiting for
 * the thread's next turn. */
export function queueStep(r: Rec): number {
  if (pyGet(r, "type") !== "queue-operation") return 0;
  const op = pyGet(r, "operation");
  return op === "enqueue" ? 1 : QUEUE_DELIVERED.includes(op) ? -1 : 0;
}

/** True for the marker a compaction writes, /compact's or the automatic
 * one's: `type: system`, `subtype: compact_boundary`. */
export function isCompaction(r: Rec): boolean {
  return pyGet(r, "type") === "system" &&
    pyGet(r, "subtype") === "compact_boundary";
}

/** The text of the prompt this record opens, or null if it opens none. */
export function turnStartText(r: Rec): string | null {
  if (opensTurn(r)) return promptText(r);
  return queuedText(r);
}

/** The number Claude Code gives the turn a user record belongs to
 * (`turnPosition.turnIndex`), or null for a record without one. */
function turnIndex(r: Rec): number | null {
  if (pyGet(r, "type") !== "user") return null;
  const idx = pyDig(r, "turnPosition", "turnIndex");
  return typeof idx === "number" && Number.isInteger(idx) ? idx : null;
}

/** turnOpens's state: the open turn's turnIndex, null where it has none,
 * whether its answer has ended, whether any record so far has carried a
 * turnPosition, and whether the answer is in flight (inFlightAfter). */
export type TurnGate = [number | null, boolean, boolean, boolean];

/** A fresh `gate` for turnOpens: no turn open, so no number, none running,
 * no turnPosition seen, and nothing in flight. */
export function newTurnGate(): TurnGate {
  return [null, true, false, false];
}

// The stop_reason of an assistant record its answer goes on from: a tool
// call, or none yet, written as the request streams.
const IN_FLIGHT_STOPS: readonly unknown[] = [null, "tool_use"];
// The system records Claude Code writes after an answer is done: its Stop
// hooks' summary and its clock.
const ANSWER_DONE: readonly unknown[] =
  ["stop_hook_summary", "turn_duration"];

/** Where `r` leaves the main thread's answer: true, in flight, after an
 * assistant record that calls a tool or has no stop_reason yet, and after
 * a tool result, the records an answer runs on between its requests;
 * false after any other assistant record (an end_turn, and the synthetic
 * stop_sequence Claude Code writes after an interrupt or an API error),
 * after any other user record but an isMeta one (a prompt, an
 * interrupt), and after the stop_hook_summary and turn_duration Claude
 * Code writes once an answer is done; null, as it was, for every other
 * record. */
function inFlightAfter(r: Rec): boolean | null {
  if (pyGet(r, "isSidechain") === true) return null;
  const type = pyGet(r, "type");
  if (type === "system") {
    return ANSWER_DONE.includes(pyGet(r, "subtype")) ? false : null;
  }
  if (type === "assistant") {
    return IN_FLIGHT_STOPS.includes(
      pyDig(r, "message", "stop_reason") ?? null);
  }
  if (type !== "user" || pyTruthy(pyGet(r, "isMeta"))) return null;
  const c = pyDig(r, "message", "content");
  return Array.isArray(c) &&
    c.some((b) => isDict(b) && pyGet(b, "type") === "tool_result");
}

/** turnStartText, less a message delivered (promptSource "system") into
 * the turn still running: one with the open turn's number, before its
 * answer has ended — an assistant record that ends its turn, or the
 * turn_duration written after one.  A batch of peer messages delivered
 * together, or a hand-back landing between a typed prompt and the first
 * request of its answer, opened a turn of its own, the answer filed under
 * the last.  A wake after the turn ended can carry its number too, so the
 * number alone is not enough.  A prompt the user sent still opens one on a
 * number already open: rewound and sent again, it is a turn of its own to
 * the hooks (billedNothing).  Records without the field open as
 * turnStartText says, and leave no number to compare the next with.  A
 * wake record with no turnPosition, in a transcript that has already shown
 * one, opens no turn: Claude Code folds it into the next request and never
 * answers it alone, and its records stay in the turn before.  A transcript
 * that never shows the field opens them as turnStartText says.
 *
 * A prompt the user typed while the answer runs, and handed to it between
 * two of its requests, opens no turn either: a promptSource "queued"
 * record written after a tool result or an assistant record that did not
 * end its turn (inFlightAfter), before the answer has ended.  Claude Code
 * gives it a promptId and a turnIndex of its own, as it does a turn's
 * prompt, but runs no Stop hook before it and answers it in the same
 * turn, so the turn keeps its prompt, its promptId and its clock, and the
 * records after it stay the turn's.  A run of them handed over together
 * leaves the answer in flight for the next.  Only "queued" is read so: a
 * prompt typed while the session is idle opens its turn whatever came
 * before it. */
export function turnOpens(r: Rec, gate: TurnGate): string | null {
  const seen = gate[2];
  const flight = gate[3];
  if (isDict(pyGet(r, "turnPosition"))) gate[2] = true;
  const text = turnStartText(r);
  if (text === null) {
    if (pyGet(r, "isSidechain") !== true && (endsTurn(r) ||
      (pyGet(r, "type") === "system" &&
        pyGet(r, "subtype") === "turn_duration"))) gate[1] = true;
    const after = inFlightAfter(r);
    if (after !== null) gate[3] = after;
    return null;
  }
  if (seen && pyGet(r, "promptSource") === "system" &&
    !isDict(pyGet(r, "turnPosition"))) return null;
  const idx = turnIndex(r);
  if (idx !== null && idx === gate[0] && !gate[1] &&
    pyGet(r, "promptSource") === "system") return null;
  if (flight && !gate[1] && pyGet(r, "promptSource") === "queued") {
    return null;
  }
  gate[0] = idx;
  gate[1] = false;
  gate[3] = false;
  return text;
}

// The framing Claude Code wraps around a message from another session or a
// subagent, when it delivers one as a turn of its own.
const PEER_LEAD = "Another Claude session sent a message:";
const HANDBACK_LEAD = "[Subagent hand-back]";
const HANDBACK_FOLLOWS = "The report follows:";
const TAG_NAME_END = new RegExp(`[${UNICODE_SPACE}>]`, "u");

/** A hand-back's report out of its frame: the preamble cut off, and the
 * indent Claude Code puts on each of its lines taken off. */
function handbackReport(body: string): string {
  if (body.startsWith(HANDBACK_LEAD)) {
    const at = body.indexOf(HANDBACK_FOLLOWS);
    body = at >= 0 ? body.slice(at + HANDBACK_FOLLOWS.length)
      : body.slice(HANDBACK_LEAD.length);
  }
  return stripSpace(body.split("\n").map(stripSpace).join("\n"));
}

/** What the first <name>...</name> in `text` holds, or null. */
function tagBody(text: string, name: string): string | null {
  let at = text.indexOf("<" + name + ">");
  if (at < 0) return null;
  at += name.length + 2;
  const end = text.indexOf("</" + name + ">", at);
  return end >= 0 ? text.slice(at, end) : null;
}

/** A slash command record's <command-name>, "/compact" for a typed
 * /compact, its blanks trimmed; "" with none. */
export function commandName(text: string): string {
  return stripSpace(tagBody(text, "command-name") ?? "");
}

/** A slash command's record as it was typed: its <command-name>, else "/"
 * and its <command-message>, and its <command-args> after a space. */
export function commandLabel(text: string): string {
  let name = commandName(text);
  if (!name) name = "/" + stripSpace(tagBody(text, "command-message") ?? "");
  const args = stripSpace(tagBody(text, "command-args") ?? "");
  return args ? name + " " + args : name;
}

/** What 🎤 prints for the turn `r` opens with `text`: the prompt, except
 * for a slash command, which reads as it was typed (commandLabel), and
 * for a message from another session or a subagent, whose text is Claude
 * Code's framing.  That reads "agent report:" and the report, or "agent
 * message:" and the message, from the record's `origin`
 * (`handbackReportText`, else `body` out of its frame), and where that is
 * missing, from the text out of its frame. */
export function openerLabel(r: Rec, text: string): string {
  if (text.startsWith(COMMAND_LEAD)) return commandLabel(text);
  const o = pyGet(r, "origin");
  let handback = false;
  let said = "";
  if (isDict(o) && pyGet(o, "kind") === "peer") {
    handback = pyTruthy(pyGet(o, "handback"));
    const rep = pyGet(o, "handbackReportText"), body = pyGet(o, "body");
    if (typeof rep === "string" && stripSpace(rep)) said = stripSpace(rep);
    else if (typeof body === "string" && stripSpace(body)) {
      said = handbackReport(stripSpace(body));
    }
  }
  if (!said && text.startsWith(PEER_LEAD)) {
    let rest = stripSpace(text.slice(PEER_LEAD.length));
    if (rest.startsWith("<") && rest.includes(">")) {
      const name = rest.slice(1).split(TAG_NAME_END, 1)[0];
      rest = rest.slice(rest.indexOf(">") + 1);
      const close = name ? rest.indexOf("</" + name + ">") : -1;
      if (close >= 0) rest = rest.slice(0, close);
    }
    rest = stripSpace(rest);
    handback = handback || rest.startsWith(HANDBACK_LEAD);
    said = handbackReport(rest);
  }
  if (!said) return text;
  return (handback ? "agent report: " : "agent message: ") + said;
}

/** True for a record written while the assistant was answering.
 *
 * A turn ends at the last record the ANSWER produced, and the transcript
 * keeps appending after that: slash-command caveats, the enqueue stamped
 * when the user typed, the compact summary.  Tool results have to stay IN:
 * they arrive as `type: user` with a LIST of blocks, where a person's
 * message is always a plain string. */
export function isWork(r: Rec): boolean {
  const t = pyGet(r, "type");
  if (t === "assistant" || t === "system") return true;
  if (t === "user") return Array.isArray(pyDig(r, "message", "content"));
  return false;
}

/** A turn's promptId and turnIndex, as _stampTurnId takes them. */
export type TurnId = { pid: string; tidx: number | null };

/** Take the turn's promptId and turnIndex off `r`, where the turn has none
 * yet.  First one wins: every user record of a turn carries the same
 * promptId, and a turn a queue-operation record opened gets its id from
 * the first tool result instead of from its opener.  A bool is not an
 * index, though it counts as an int elsewhere. */
export function _stampTurnId(cur: TurnId, r: Rec): void {
  const pid = pyGet(r, "promptId");
  if (pyTruthy(pid) && !cur.pid) cur.pid = printableText(pid);
  const idx = pyDig(r, "turnPosition", "turnIndex");
  if (cur.tidx === null && typeof idx === "number" && Number.isInteger(idx)) {
    cur.tidx = idx;
  }
}

// Characters per token for the compaction summary, calibrated against the
// metadata: two compactions summarised to 16,201 and 23,659 characters
// against postTokens of 6,597 and 8,737, which is the summary plus the
// handful of preserved messages.
const SUMMARY_CPT = 4.0;

/** The tokens a compaction's summary `text` is estimated to hold, at
 * SUMMARY_CPT characters a token: what the summariser wrote. */
export function summaryTokens(text: string): number {
  return Math.trunc(charLen(text) / SUMMARY_CPT);
}

/** +adds/-removes one record's tool result wrote, counted the way a diff
 * is: over the `structuredPatch` an Edit's result carries, one hunk line at
 * a time, `+` added and `-` removed; a Write to a NEW file, `type:
 * "create"`, adds every line of its `content`.  `seen` holds the tool-use
 * ids counted already, since a resumed or compacted transcript can carry a
 * result twice; a result with no id is counted. */
export function diffLines(r: Rec, seen: Set<string>): [number, number] {
  const res = pyGet(r, "toolUseResult");
  if (!isDict(res)) return [0, 0];
  let tid = "";
  const content = pyOr(pyDig(r, "message", "content"), []);
  // Iterating a string or a dict meets no dict, so only a list has blocks.
  for (const block of Array.isArray(content) ? content : []) {
    if (isDict(block) && pyTruthy(pyGet(block, "tool_use_id"))) {
      tid = printableText(pyGet(block, "tool_use_id"));
      break;
    }
  }
  if (tid) {
    if (seen.has(tid)) return [0, 0];
    seen.add(tid);
  }
  let added = 0, removed = 0;
  const patch = pyGet(res, "structuredPatch");
  if (Array.isArray(patch) && patch.length) {
    for (const hunk of patch) {
      const lines = pyOr(pyGet(pyOr(hunk, {}), "lines"), []);
      // A string is iterated by character, a code point.
      const each = typeof lines === "string" ? Array.from(lines)
        : Array.isArray(lines) ? lines : [];
      for (const line of each) {
        if (typeof line !== "string" || !line) continue;
        if (line[0] === "+") added += 1;
        else if (line[0] === "-") removed += 1;
      }
    }
  } else if (pyGet(res, "type") === "create" &&
    typeof pyGet(res, "content") === "string") {
    added += lineCount(pyGet(res, "content") as string);
  }
  return [added, removed];
}

// Unicode's line boundaries, as str.splitlines takes them.
const LINE_BREAK_CODES: ReadonlySet<number> = new Set([
  0x0a, 0x0b, 0x0c, 0x0d, 0x1c, 0x1d, 0x1e, 0x85, 0x2028, 0x2029,
]);

/** The lines in `s`, len(s.splitlines()): a break ends a line, and a last
 * line without one is a line too. */
function lineCount(s: string): number {
  if (!s) return 0;
  const normalized = s.replace(/\r\n/g, "\n");
  const breaks = Array.from(normalized).filter((ch) =>
    LINE_BREAK_CODES.has(ch.codePointAt(0) ?? -1),
  ).length;
  const tail = LINE_BREAK_CODES.has(
    normalized.charCodeAt(normalized.length - 1),
  ) ? 0 : 1;
  return breaks + tail;
}

/** +adds/-removes across everything one thread wrote: diffLines over every
 * record, deduped across them.  An agent row, the main thread and each
 * turn count their own this way; the payload's pair is the session's. */
export function agentDiff(records: readonly Rec[]): [number, number] {
  let added = 0, removed = 0;
  const seen = new Set<string>();
  for (const r of records) {
    const [a, d] = diffLines(r, seen);
    added += a;
    removed += d;
  }
  return [added, removed];
}
