// Background task state machine (Bash shells, Monitor streams, task
// notifications) and agent completion scanning.

import { lastLine } from "../output_lines.ts";
import { isDict, pyDig, pyGet, pyHas, pyOr, pyTruthy } from "../py.ts";
import { printableText, stripSpace } from "../exact.ts";
import {
  BG_COMMAND_HEAD, BG_COMMAND_MAX, BG_ENDED_KEEP, BG_LABEL_MAX, BG_NEWLINE,
  tsEpoch,
} from "../transcript_math.ts";
import type { BgKind, BgTask, Rec } from "../transcript_math.ts";

// The terminal states a TaskOutput reading can report for the task it read.
export const TASK_ENDED: ReadonlySet<unknown> =
  new Set(["completed", "failed", "killed", "stopped"]);

/** The `<task-notification>` a record delivers, or "".
 *
 * An agent's file holds one as a `queued_command` attachment; a thread
 * Claude Code woke with it holds a plain user record whose content is the
 * notification itself. */
export function notificationText(r: Rec): string {
  const a = pyOr(pyGet(r, "attachment"), {});
  let c: unknown = pyGet(a, "type") === "queued_command" ? pyGet(a, "prompt")
    : pyGet(r, "type") === "user" ? pyDig(r, "message", "content") : null;
  if (Array.isArray(c)) {
    c = c.filter(isDict).map((b) => printableText(pyOr(pyGet(b, "text"), "")))
      .join("");
  }
  return typeof c === "string" && c.includes("<task-notification>") ? c : "";
}

const TASK_ID = /<task-id>([^<]+)<\/task-id>/;

/** What a Monitor's last notification says when it runs out its timeout,
 * with no `<status>`: it has ended all the same.  Claude Code opens the
 * event with it; the same words later in an event are the watched
 * stream's own. */
export const MONITOR_EXPIRED = "<event>[Monitor expired";

/** What a thread knows of a background task while it runs, for the band's
 * tree: its kind, its call's label (backgroundLabel), the epoch it opened,
 * null where the record that opened it had no stamp, its call's command on
 * one line (backgroundCommand), the file its output is written to, "" where
 * no record has named one yet, and, of a Monitor, the last line of its
 * latest event (taskEvent), "" for none. */
type BgRun = {
  readonly kind: BgKind;
  readonly label: string;
  readonly start: number | null;
  readonly command: string;
  readonly output: string;
  readonly last: string;
};

/** One entry of a thread's BgTasks, by its phase:
 *
 * - `call`, keyed by tool-use id: a Bash or Monitor call waiting on its
 *   result, with the id of the assistant message that made it ("" for
 *   none), its label and its command;
 * - `open`, keyed by task id: a task its call's result opened;
 * - `closed`, keyed by task id: a task the thread heard the end of on a
 *   stamped record, with that stamp as its `end` and the exit code its
 *   notification gives (taskExit), null for none.
 *
 *   (none) ─call─▶ call ─result with a task id─▶ open ─end─▶ closed
 *                   │                             ▲             │
 *                   │                             └─opened again┘
 *                   └─▶ gone: any other result, or another message
 *
 * An open task that ends on an unstamped record is gone, not closed. */
export type BgEntry =
  | { readonly phase: "call"; readonly msg: string; readonly label: string;
    readonly command: string }
  | ({ readonly phase: "open" } & BgRun)
  | ({ readonly phase: "closed"; readonly end: number;
    readonly exit: number | null } & BgRun);

/** A thread's background tasks, by id, in the order each came into its
 * phase: its calls waiting on a result, its open tasks and the latest
 * BG_ENDED_KEEP of its closed ones (scanBackground). */
export type BgTasks = Map<string, BgEntry>;

/** The tools whose calls can open a background task. */
const BG_TOOLS: ReadonlySet<unknown> = new Set(["Bash", "Monitor"]);

/** Where a background Bash call's result names the file its output is
 * written to. */
const BG_OUTPUT = /Output is being written to: (\S+?)\.?(?=\s|$)/;

/** Where a `<task-notification>` names its task's output file. */
const TASK_OUTPUT = /<output-file>([^<]+)<\/output-file>/;

/** A `<task-notification>`'s summary, and a Monitor's event in one. */
const TASK_SUMMARY = /<summary>([^<]*)<\/summary>/;
const TASK_EVENT = /<event>([^<]*)<\/event>/;

/** An exit code as a summary states it: `completed (exit code 0)`,
 * `failed with exit code 1`, a Monitor's `script failed (exit 2)`. */
const EXIT_CODE = /\bexit(?: code)? (-?\d+)\b/g;

/** The characters a notification's text escapes, by their entities. */
const ENTITIES: { readonly [name: string]: string } = {
  lt: "<", gt: ">", amp: "&", quot: '"', apos: "'", "#39": "'" };

/** A notification's element text with its entities read. */
function elementText(s: string): string {
  return s.replace(/&(lt|gt|amp|quot|apos|#39);/g,
    (_m, e: string) => ENTITIES[e]);
}

/** The exit code `<task-notification>` text gives in its summary, the last
 * the summary states, as the quoted command before it can state one too;
 * null where it gives none. */
export function taskExit(text: string): number | null {
  const sum = TASK_SUMMARY.exec(text);
  const last = sum ? [...sum[1].matchAll(EXIT_CODE)].at(-1) : undefined;
  return last ? Number(last[1]) : null;
}

/** The last line with text of the Monitor event `<task-notification>`
 * text carries (lastLine), its entities read; "" for none. */
export function taskEvent(text: string): string {
  const ev = TASK_EVENT.exec(text);
  return ev ? lastLine(elementText(ev[1])) : "";
}

/** A background task's label off its call's input: its `description`,
 * else its `command`, each cut to its first line with text and to
 * BG_LABEL_MAX characters; "" for neither. */
export function backgroundLabel(input: unknown): string {
  for (const k of ["description", "command"]) {
    const v = pyGet(input, k);
    if (typeof v !== "string") continue;
    const line = v.split("\n").map(stripSpace).find((l) => l) ?? "";
    if (line) return Array.from(line).slice(0, BG_LABEL_MAX).join("");
  }
  return "";
}

/** A background task's command off its call's input, on one line: its
 * lines with text, each stripped, joined by BG_NEWLINE, cut to
 * BG_COMMAND_MAX characters where it was longer: its first
 * BG_COMMAND_HEAD, `…` and its last; "" for none. */
export function backgroundCommand(input: unknown): string {
  const v = pyGet(input, "command");
  if (typeof v !== "string") return "";
  const cs = Array.from(v.split("\n").map(stripSpace).filter((l) => l)
    .join(BG_NEWLINE));
  return cs.length > BG_COMMAND_MAX
    ? cs.slice(0, BG_COMMAND_HEAD).join("") + "…" +
      cs.slice(cs.length - (BG_COMMAND_MAX - BG_COMMAND_HEAD - 1)).join("")
    : cs.join("");
}

/** The output file a tool result block names, as a background Bash call's
 * result states it; "" for none. */
export function backgroundOutput(block: unknown): string {
  let c = pyGet(block, "content");
  if (Array.isArray(c)) {
    c = c.filter(isDict).map((b) => printableText(pyOr(pyGet(b, "text"), "")))
      .join("");
  }
  const m = typeof c === "string" ? BG_OUTPUT.exec(c) : null;
  return m ? m[1] : "";
}

/** A BgRun as the band's tree draws it, with its id. */
function runRow(id: string, t: BgRun): BgTask {
  return { id, kind: t.kind, label: t.label, start: t.start,
    command: t.command, output: t.output };
}

/** The open tasks of `tasks`, in the order they opened, each with the last
 * line of its latest event where it has one. */
export function backgroundTasks(tasks: BgTasks): BgTask[] {
  const out: BgTask[] = [];
  for (const [id, t] of tasks) {
    if (t.phase === "open") {
      out.push({ ...runRow(id, t), ...t.last ? { last: t.last } : {} });
    }
  }
  return out;
}

/** The closed tasks of `tasks`, in the order they closed, each with its
 * end, its exit code where known and the last line of its latest event
 * where it had one. */
export function endedTasks(tasks: BgTasks): BgTask[] {
  const out: BgTask[] = [];
  for (const [id, t] of tasks) {
    if (t.phase === "closed") {
      out.push({ ...runRow(id, t), end: t.end,
        ...t.exit === null ? {} : { exit: t.exit },
        ...t.last ? { last: t.last } : {} });
    }
  }
  return out;
}

/** The open tasks of `tasks` as [task id, kind], in the order they
 * opened: what keeps an agent that ended its turn alive while it waits,
 * as Claude Code parks it on `bash:<id>` or `monitor:<id>` and marks it
 * completed, and the payload carries neither. */
export function openKinds(tasks: BgTasks): [string, BgKind][] {
  const out: [string, BgKind][] = [];
  for (const [id, t] of tasks) if (t.phase === "open") out.push([id, t.kind]);
  return out;
}

/** What one record says of a thread's background tasks, in the order
 * bgStep takes it:
 *
 * - `message`: a record of assistant message `msg`, which lets go of every
 *   call another message made;
 * - `call`: a Bash or Monitor call;
 * - `open`: a result handing back a task's id, with the record's stamp and
 *   its tool results as [tool-use id, output file it names];
 * - `answered`: a tool result, which lets its call go;
 * - `output`: a notification naming a task's output file;
 * - `event`: a notification carrying an event, its last line;
 * - `close`: the end of a task, with the record's stamp and the exit code
 *   its notification gives. */
export type BgEvent =
  | { readonly kind: "message"; readonly msg: string }
  | { readonly kind: "call"; readonly id: string; readonly msg: string;
    readonly label: string; readonly command: string }
  | { readonly kind: "open"; readonly id: string; readonly task: BgKind;
    readonly at: number | null;
    readonly results: readonly (readonly [string, string])[] }
  | { readonly kind: "answered"; readonly id: string }
  | { readonly kind: "output"; readonly id: string; readonly output: string }
  | { readonly kind: "event"; readonly id: string; readonly line: string }
  | { readonly kind: "close"; readonly id: string;
    readonly at: number | null; readonly exit: number | null };

/** The events record `r` makes of a thread's background tasks (BgEvent).
 *
 * A task opens on the tool result that hands back its id —
 * `backgroundTaskId` for a Bash run in the background, `taskId` beside
 * `timeoutMs` for a Monitor.  It closes on a `<task-notification>` for
 * that id that carries a `<status>`, or says a Monitor expired
 * (MONITOR_EXPIRED), which carries none, or on the thread ending it
 * itself: TaskStop's result, or TaskOutput reading it finished.  Its label
 * and command are its call's (backgroundLabel, backgroundCommand).  Its
 * output file is the one a Bash call's result names (backgroundOutput), or
 * else the `<output-file>` of the first `<task-notification>` for it that
 * names one, as each of a Monitor's does. */
function backgroundEvents(r: Rec): BgEvent[] {
  const out: BgEvent[] = [];
  const id = pyDig(r, "message", "id");
  const msg = pyGet(r, "type") === "assistant" && typeof id === "string"
    ? id : "";
  if (msg) out.push({ kind: "message", msg });
  const content = pyDig(r, "message", "content");
  const results: [string, string][] = [];
  if (Array.isArray(content)) {
    for (const b of content) {
      if (!isDict(b)) continue;
      const type = pyGet(b, "type");
      if (type === "tool_use" && BG_TOOLS.has(pyGet(b, "name")) &&
        pyTruthy(pyGet(b, "id"))) {
        const input = pyGet(b, "input");
        out.push({ kind: "call", id: printableText(pyGet(b, "id")), msg,
          label: backgroundLabel(input), command: backgroundCommand(input) });
      } else if (type === "tool_result" &&
        pyTruthy(pyGet(b, "tool_use_id"))) {
        results.push([printableText(pyGet(b, "tool_use_id")),
          backgroundOutput(b)]);
      }
    }
  }
  const at = tsEpoch(pyOr(pyGet(r, "timestamp"), ""));
  const res = pyGet(r, "toolUseResult");
  if (isDict(res)) {
    if (pyTruthy(pyGet(res, "backgroundTaskId"))) {
      out.push({ kind: "open", id: printableText(pyGet(res,
        "backgroundTaskId")), task: "bash", at, results });
    } else if (pyTruthy(pyGet(res, "taskId")) && pyHas(res, "timeoutMs")) {
      out.push({ kind: "open", id: printableText(pyGet(res, "taskId")),
        task: "monitor", at, results });
    } else if (pyTruthy(pyGet(res, "task_id")) && pyHas(res, "message")) {
      out.push({ kind: "close", id: printableText(pyGet(res, "task_id")), at,
        exit: null });
    }
    const task = pyGet(res, "task");
    if (isDict(task) && TASK_ENDED.has(pyGet(task, "status"))) {
      out.push({ kind: "close",
        id: printableText(pyOr(pyGet(task, "task_id"), "")), at, exit: null });
    }
  }
  for (const [c] of results) out.push({ kind: "answered", id: c });
  const text = notificationText(r);
  const m = text ? TASK_ID.exec(text) : null;
  if (m) {
    const task = stripSpace(m[1]);
    const file = TASK_OUTPUT.exec(text);
    if (file) {
      out.push({ kind: "output", id: task, output: stripSpace(file[1]) });
    }
    const line = taskEvent(text);
    if (line) out.push({ kind: "event", id: task, line });
    if (text.includes("<status>") || text.includes(MONITOR_EXPIRED)) {
      out.push({ kind: "close", id: task, at, exit: taskExit(text) });
    }
  }
  return out;
}

/** `tasks` moved on by event `e` (BgEntry's diagram).
 *
 * A call lives until its result, or until a record of another assistant
 * message: the API takes no request until every tool_use of the last
 * answer has its tool_result, so a call still waiting then was cut off (an
 * interrupt, a crash) and its result never comes.  A task's result takes
 * the label and command of the first call its record answers.  Only an
 * open task takes an output file, where it has none, and an event, where
 * it is a Monitor; only an open task closes, and a closed one is dropped
 * once BG_ENDED_KEEP others closed after it.  A task opened again after it
 * closed is open alone, after every task opened before it. */
export function bgStep(tasks: BgTasks, e: BgEvent): void {
  switch (e.kind) {
    case "message":
      for (const [k, t] of tasks) {
        if (t.phase === "call" && t.msg !== e.msg) tasks.delete(k);
      }
      return;
    case "call": {
      const got = tasks.get(e.id);
      if (got === undefined || got.phase === "call") {
        tasks.set(e.id, { phase: "call", msg: e.msg, label: e.label,
          command: e.command });
      }
      return;
    }
    case "open": {
      const via = e.results.find(([k]) => tasks.get(k)?.phase === "call");
      const call = via === undefined ? undefined : tasks.get(via[0]);
      const got = tasks.get(e.id);
      const run: BgEntry = { phase: "open", kind: e.task,
        label: call?.label ?? "", start: e.at, command: call?.command ?? "",
        output: via?.[1] ?? "", last: got?.phase === "open" ? got.last : "" };
      switch (got?.phase) {
        case undefined:
        case "call":
        case "open":
          tasks.set(e.id, run);
          return;
        case "closed":
          tasks.delete(e.id);
          tasks.set(e.id, run);
          return;
      }
      const unknown: never = got;
      throw new Error(`unknown entry ${JSON.stringify(unknown)}`);
    }
    case "answered":
      if (tasks.get(e.id)?.phase === "call") tasks.delete(e.id);
      return;
    case "output": {
      const got = tasks.get(e.id);
      if (got?.phase === "open" && !got.output) {
        tasks.set(e.id, { ...got, output: e.output });
      }
      return;
    }
    case "event": {
      const got = tasks.get(e.id);
      if (got?.phase === "open" && got.kind === "monitor") {
        tasks.set(e.id, { ...got, last: e.line });
      }
      return;
    }
    case "close": {
      const got = tasks.get(e.id);
      if (got?.phase !== "open") return;
      tasks.delete(e.id);
      if (e.at === null) return;
      tasks.set(e.id, { ...got, phase: "closed", end: e.at, exit: e.exit });
      const closed = [...tasks.keys()]
        .filter((k) => tasks.get(k)!.phase === "closed");
      for (const k of closed.slice(0, -BG_ENDED_KEEP)) tasks.delete(k);
      return;
    }
  }
  const unknown: never = e;
  throw new Error(`unknown event ${JSON.stringify(unknown)}`);
}

/** Fold one record into `tasks`, the background tasks a thread started
 * (BgTasks): backgroundEvents, each through bgStep. */
export function scanBackground(r: Rec, tasks: BgTasks): void {
  for (const e of backgroundEvents(r)) bgStep(tasks, e);
}

/** Fold one main-transcript record into `ends`, {agent id: the epoch of the
 * latest record saying that agent finished}.
 *
 * A background agent finishes on a `<task-notification>` for its id that
 * carries a `<status>`; a foreground one on the Agent call's result, whose
 * toolUseResult names its agentId beside a terminal status.  The LATEST end
 * is kept, because an agent resumed by SendMessage finishes again. */
export function scanAgentEnd(r: Rec, ends: Map<string, number>): void {
  const res = pyGet(r, "toolUseResult");
  let aid: string;
  if (isDict(res) && pyTruthy(pyGet(res, "agentId")) &&
    TASK_ENDED.has(pyGet(res, "status"))) {
    aid = printableText(pyGet(res, "agentId"));
  } else {
    const text = notificationText(r);
    const m = text.includes("<status>") ? TASK_ID.exec(text) : null;
    if (!m) return;
    aid = stripSpace(m[1]);
  }
  const t = tsEpoch(pyOr(pyGet(r, "timestamp"), ""));
  if (t !== null && t > (ends.get(aid) ?? -Infinity)) ends.set(aid, t);
}
