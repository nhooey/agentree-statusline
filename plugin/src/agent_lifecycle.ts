// A subagent's lifecycle: its status as the band's document carries it
// (subagent_tasks.ts's taskStatus, off `$.agent.list()`), and what the
// row and the tree read off it: the phase and mode marks, whether its
// clock runs, whether it has ended, and when it last wrote.
//
//   status     phase  mode                          live  ended
//   running    🟢     🚦 🔧 🤖, or none with no ETA  yes   no
//   pending    🟡     🥚                            no    no
//   waiting    🟡     💤 💻 📡, else 📋             yes   no
//   completed  🟡     💥, else 💤 💻 📡, else ⛳    yes   no    parked
//              ⚫     💥, else ✅                   no    yes   not parked
//   failed     ⚫     💥, else ❌                   no    yes
//   killed     ⚫     🛑                            no    yes
//   unknown    its first two characters, amber      no    no
//
// A completed agent is parked while an agent under it is at work, a
// background task it started is open, or its ETA has time left.  A
// pending one is queued: neither live, since its clock has not started,
// nor ended.
//
// A usage here is any value, read through pyGet: an own key's value, null
// included, else the default.
import {
  E_MODE_AGENTS, E_MODE_API_ERROR, E_MODE_DONE, E_MODE_ETA, E_MODE_FAILED,
  E_MODE_HELD, E_MODE_KILLED, E_MODE_MONITOR, E_MODE_QUEUED, E_MODE_SHELL,
  E_PHASE_END, E_PHASE_PAUSE, E_PHASE_RUN, E_TOOL, E_WAIT, E_WORK,
} from "./spec.ts";
import { pyGet, pyTruthy } from "./py.ts";
import { charSlice, firstMin, valueText } from "./exact.ts";
import {
  WAITING_TOOLS, etaFinish, parseEtaReport,
} from "./claude_records.ts";
import type { ThreadMode } from "./claude_records.ts";

/** The statuses the renderer knows: `$.agent.list()`'s AgentStatus, an
 * idle teammate read as completed (taskStatus). */
export const TASK_STATUSES = ["pending", "running", "waiting", "completed",
  "failed", "killed"] as const;
export type KnownStatus = (typeof TASK_STATUSES)[number];

/** A task's status: one the renderer knows, or any other value as its
 * text, "" for a missing or false one. */
export type TaskStatus =
  | { readonly kind: KnownStatus }
  | { readonly kind: "unknown"; readonly text: string };

/** The status a task's `status` field holds. */
export function parseStatus(v: unknown): TaskStatus {
  const known = TASK_STATUSES.find((k) => k === v);
  if (known !== undefined) return { kind: known };
  return { kind: "unknown", text: pyTruthy(v) ? valueText(v) : "" };
}

/** Whether it keeps the agent that started it waiting: running, or queued
 * to run (runningParents). */
export function holdsParent(s: TaskStatus): boolean {
  return s.kind === "running" || s.kind === "pending";
}

/** Whether it stopped short: failed or killed.  Its background tasks, its
 * inbox and its ETA stop with it, and its ⛳ is read at its end. */
export function stopped(s: TaskStatus): boolean {
  return s.kind === "failed" || s.kind === "killed";
}

/** What the row and the tree read of an agent at a moment: the phase and
 * mode marks (the header's table), whether its clock runs on to now
 * (live), whether it has ended, its last record (`end`, `last_seen` else
 * `last_epoch`: the end of one that has ended, the start of a pause), and
 * `heldUntil`: the ETA run-out of a completed agent whose report gave time
 * left (null for every other status or report). */
export type Lifecycle = {
  readonly phase: string;
  readonly mode: string;
  readonly live: boolean;
  readonly ended: boolean;
  readonly end: number | null;
  readonly heldUntil: number | null;
};

/** The lifecycle of an agent of status `s` with `usage` at `now`, with an
 * agent under it at work where `waitingOn`. */
export function lifecycle(s: TaskStatus, usage: unknown, waitingOn: boolean,
  now: number): Lifecycle {
  const end = (pyGet(usage, "last_seen") ?? pyGet(usage, "last_epoch")) as
    number | null;
  const at = (phase: string, mode: string, live: boolean,
    ended: boolean, heldUntil: number | null = null): Lifecycle =>
    ({ phase, mode, live, ended, end, heldUntil });
  // Claude Code calls an agent whose last request failed for good
  // completed; the mark says why it stopped.
  const apiError = pyTruthy(pyGet(usage, "api_error", false));
  switch (s.kind) {
    case "running":
      return at(E_PHASE_RUN, modeMark(agentThreadMode(usage)), true, false);
    case "pending":
      return at(E_PHASE_PAUSE, E_MODE_QUEUED, false, false);
    case "waiting":
      return at(E_PHASE_PAUSE, parkMode(usage, waitingOn, E_MODE_HELD), true,
        false);
    case "completed": {
      const heldUntil = etaRunOut(pyGet(usage, "eta"));
      const parked = (heldUntil !== null && heldUntil > now) || waitingOn ||
        pyTruthy(pyGet(usage, "background", []));
      const mode = apiError ? E_MODE_API_ERROR
        : parked ? parkMode(usage, waitingOn, E_MODE_ETA) : E_MODE_DONE;
      return at(parked ? E_PHASE_PAUSE : E_PHASE_END, mode, parked, !parked,
        heldUntil);
    }
    case "failed":
      return at(E_PHASE_END, apiError ? E_MODE_API_ERROR : E_MODE_FAILED,
        false, true);
    case "killed":
      return at(E_PHASE_END, E_MODE_KILLED, false, true);
    case "unknown":
      return at(charSlice(s.text, null, 2), "", false, false);
  }
  const unreachable: never = s;
  return unreachable;
}

/** A list field of `usage`, empty for missing or false. */
function usageList(usage: unknown, k: string): readonly any[] {
  const v = pyGet(usage, k, []);
  return pyTruthy(v) ? (v as readonly any[]) : [];
}

/** Earliest numeric timestamp among `entries` (`[epoch, toolName]`), or
 * null where none is stamped. */
function minStamp(entries: readonly any[]): number | null {
  const stamps = entries.map((p) => p[0])
    .filter((t): t is number => typeof t === "number");
  return stamps.length ? firstMin(stamps) : null;
}

/** What a running agent is doing and when it entered that state, from its
 * `usage`: a call in WAITING_TOOLS before any other pending tool, else
 * answering, or none with no ETA (whose transcript is not read). */
export function agentThreadMode(usage: unknown): ThreadMode {
  if (pyGet(usage, "eta") === null) return { kind: "none" };
  const pending = usageList(usage, "pending");
  const waits = pending.filter((p) => WAITING_TOOLS.has(p[1]));
  if (waits.length) return { kind: "wait", since: minStamp(waits) };
  if (pending.length) return { kind: "tool", since: minStamp(pending) };
  const ls = pyGet(usage, "last_seen");
  return { kind: "work", since: typeof ls === "number" ? ls : null };
}

/** The Doing glyph of `m`, "" for none. */
function modeMark(m: ThreadMode): string {
  switch (m.kind) {
    case "wait":
    case "idle":
      return E_WAIT;
    case "tool":
      return E_TOOL;
    case "work":
      return E_WORK;
    case "none":
      return "";
  }
  const unreachable: never = m;
  return unreachable;
}

/** A parked agent's mode: on its agents, else its shell, else its
 * Monitor, else `otherwise`. */
function parkMode(usage: unknown, waitingOn: boolean,
  otherwise: string): string {
  if (waitingOn) return E_MODE_AGENTS;
  const kinds = usageList(usage, "background").map((b) => b[1]);
  return kinds.includes("bash") ? E_MODE_SHELL
    : kinds.includes("monitor") ? E_MODE_MONITOR : otherwise;
}

/** When `eta`, a report as (epoch, seconds left), runs out: `at + left`
 * where `left > 0` (Infinity included), else null (no report, a 0s
 * sign-off, a malformed value, or a sum that is NaN).  A report of 0s is
 * the skill's sign-off, and liveEta reads a SubagentHandback call as one:
 * an agent that has handed back, and has not been resumed since, has
 * finished. */
export function etaRunOut(eta: unknown): number | null {
  const r = parseEtaReport(eta);
  if (r === null || !(r.left > 0)) return null;
  const finish = etaFinish(r);
  return Number.isNaN(finish) ? null : finish;
}
