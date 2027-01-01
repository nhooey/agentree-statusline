// Read-only structured progress sidecar parser and row renderer.
//
// Reads parsed JSON sidecars written atomically by long-running batch tools
// under `${XDG_STATE_HOME:-$HOME/.local/state}/agent-runs/<run-id>.json` and
// renders compact live progress rows styled consistently with the rest of
// agentree-statusline. Pure core: zero I/O, zero process calls, zero clocks.
import { E_ETA, E_IDLE, E_RUN } from "./spec.ts";
import { durFmt, grade } from "./formatting.ts";
import type { Settings } from "./formatting.ts";
import { cmpStr, daysFromCivil, daysIn, stripEnd } from "./exact.ts";
import { hidden } from "./grid.ts";
import type { Piece } from "./grid.ts";
import { isDict } from "./py.ts";
import type { Dict } from "./py.ts";
import { cut, paint, span, width } from "./spans.ts";
import type { Span } from "./spans.ts";

export type AgentRunsEnv = {
  readonly XDG_STATE_HOME?: string;
  readonly HOME?: string;
};

export type AgentRunSidecar = {
  readonly run_id: string;
  readonly repo: string;
  readonly step: string;
  readonly pid: number;
  readonly started_at_ms: number;
  readonly deadline_at_ms: number | null;
  readonly completed: number;
  readonly total: number;
  readonly status: string;
  readonly tool: string | null;
};

export type AgentRunSnapshot = {
  readonly run: AgentRunSidecar;
  readonly pidAlive: boolean | null;
};

/** Resolve the sidecar directory from environment variables:
 * `${XDG_STATE_HOME:-$HOME/.local/state}/agent-runs`.
 * Returns null when neither `XDG_STATE_HOME` nor `HOME` is set and non-empty. */
export function agentRunsDir(env: AgentRunsEnv): string | null {
  const xdg = env.XDG_STATE_HOME?.trim();
  if (xdg) return `${stripEnd(xdg, "/")}/agent-runs`;
  const home = env.HOME?.trim();
  if (home) return `${stripEnd(home, "/")}/.local/state/agent-runs`;
  return null;
}

const isNonNegFinite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v) && v >= 0;

const isNonNegInt = (v: unknown): v is number =>
  isNonNegFinite(v) && Number.isInteger(v);

const isPosInt = (v: unknown): v is number =>
  isNonNegInt(v) && v > 0;

const decodeJsonOrValue = (raw: unknown): unknown => {
  if (typeof raw !== "string") return raw;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
};

// Values >= 1e11 are epoch milliseconds (post-1973); smaller non-negative
// values are epoch seconds (covers dates through year 5138 AD).
const EPOCH_MS_CUTOFF = 1e11;

const RFC3339_RE =
  /^(\d{4})-(\d{2})-(\d{2})[Tt ](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(?:([Zz])|([+-])(\d{2}):(\d{2}))$/;

const parseRfc3339Ms = (raw: string): number | null => {
  const m = RFC3339_RE.exec(raw.trim());
  if (m === null) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);
  if (
    year < 1 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > daysIn(year, month) ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    return null;
  }
  const frac = m[7];
  const fracMs = frac !== undefined
    ? Number(frac.slice(0, 3).padEnd(3, "0"))
    : 0;
  const offsetMs = m[8] !== undefined
    ? 0
    : (() => {
      const oh = Number(m[10]);
      const om = Number(m[11]);
      if (oh > 23 || om > 59) return null;
      const sign = m[9] === "+" ? 1 : -1;
      return sign * (oh * 60 + om) * 60_000;
    })();
  if (offsetMs === null) return null;
  const utcSec = daysFromCivil(year, month, day) * 86_400 +
    hour * 3600 + minute * 60 + second;
  const ms = utcSec * 1000 + fracMs - offsetMs;
  return Number.isFinite(ms) ? ms : null;
};

const parseTimestampMs = (v: unknown): number | null => {
  if (typeof v === "number") {
    if (!isNonNegFinite(v)) return null;
    return v >= EPOCH_MS_CUTOFF ? Math.round(v) : Math.round(v * 1000);
  }
  if (typeof v === "string") return parseRfc3339Ms(v);
  return null;
};

const parseOptionalTimestampMs = (v: unknown): number | null | undefined => {
  if (v === null || v === undefined) return null;
  const parsed = parseTimestampMs(v);
  return parsed === null ? undefined : parsed;
};

const sanitizeLabel = (raw: string): string =>
  Array.from(raw.replace(/[\r\n\t]+/g, " "))
    .filter((ch) => {
      const cp = ch.codePointAt(0) ?? 0;
      return cp >= 0x20 && cp !== 0x7f;
    })
    .join("")
    .replace(/ {2,}/g, " ")
    .trim();

type CommonFields = Omit<AgentRunSidecar, "started_at_ms" | "deadline_at_ms">;

const parseCommonFields = (
  val: Dict,
  fallbackRunId?: string,
): CommonFields | null => {
  const repo = typeof val.repo === "string" ? sanitizeLabel(val.repo) : "";
  const step = typeof val.step === "string" ? sanitizeLabel(val.step) : "";
  if (
    repo.length === 0 ||
    step.length === 0 ||
    !isPosInt(val.pid) ||
    !isNonNegInt(val.completed) ||
    !isNonNegInt(val.total)
  ) {
    return null;
  }

  let status = "running";
  if (val.status !== undefined && val.status !== null) {
    if (typeof val.status !== "string" || val.status.trim().length === 0) {
      return null;
    }
    status = val.status.trim().toLowerCase();
  }

  let run_id = fallbackRunId?.trim() ?? "";
  if (val.run_id !== undefined && val.run_id !== null) {
    if (typeof val.run_id !== "string" || val.run_id.trim().length === 0) {
      return null;
    }
    run_id = val.run_id.trim();
  }

  let tool: string | null = null;
  if (val.tool !== undefined && val.tool !== null) {
    if (typeof val.tool !== "string") return null;
    const trimmed = val.tool.trim();
    tool = trimmed.length > 0 ? trimmed : null;
  }

  return {
    run_id,
    repo,
    step,
    pid: val.pid,
    completed: val.completed,
    total: val.total,
    status,
    tool,
  };
};

/** Parse and validate a structured progress sidecar JSON string or object.
 * Returns null on malformed JSON, missing/invalid required fields, or wrong
 * types. Allows `completed >= total` so `isAgentRunActive` can classify
 * finished runs cleanly instead of treating them as malformed. */
export function parseAgentRunSidecar(
  raw: unknown,
  fallbackRunId?: string,
): AgentRunSidecar | null {
  const val = decodeJsonOrValue(raw);
  if (!isDict(val)) return null;
  const common = parseCommonFields(val, fallbackRunId);
  if (common === null) return null;
  const started_at_ms = parseTimestampMs(val.started_at);
  const deadline_at_ms = parseOptionalTimestampMs(val.deadline_at);
  if (started_at_ms === null || deadline_at_ms === undefined) return null;
  return {
    ...common,
    started_at_ms,
    deadline_at_ms,
  };
}

/** Whether a parsed sidecar represents an active run that should be rendered.
 * Returns false on a dead PID (`pidAlive === false`), non-running `status`,
 * or completed progress (`total > 0 && completed >= total`). */
export function isAgentRunActive(
  run: AgentRunSidecar,
  pidAlive: boolean | null,
): boolean {
  if (pidAlive === false) return false;
  if (run.status !== "running") return false;
  if (run.total > 0 && run.completed >= run.total) return false;
  return true;
}

const compareRuns = (a: AgentRunSidecar, b: AgentRunSidecar): number =>
  (a.started_at_ms - b.started_at_ms) ||
  cmpStr(a.run_id, b.run_id) ||
  cmpStr(a.repo, b.repo) ||
  (a.pid - b.pid) ||
  cmpStr(a.step, b.step);

/** Filter snapshots to active runs, sorted deterministically by
 * `started_at_ms` ascending, then `run_id` ascending. */
export function selectActiveAgentRuns(
  snapshots: readonly AgentRunSnapshot[],
): readonly AgentRunSidecar[] {
  return snapshots
    .filter((snap) => isAgentRunActive(snap.run, snap.pidAlive))
    .map((snap) => snap.run)
    .sort(compareRuns);
}

const SEGMENT_GAP = "  ";

/** Shed order when the terminal is narrower than the full agent-run row. */
const RUN_SHED: readonly string[] = ["countdown", "step"];

const countdownSpans = (
  st: Settings,
  run: AgentRunSidecar,
  nowMs: number,
): readonly Span[] => {
  const sep = st.markSp;
  if (run.deadline_at_ms !== null) {
    const remainingS = (run.deadline_at_ms - nowMs) / 1000;
    if (remainingS > 0) {
      const fig = durFmt(st, remainingS);
      return [
        span(E_ETA + sep),
        paint(grade("countdown", "F_ETA", fig, st.colourMode), fig),
      ];
    }
    const overdueS = (nowMs - run.deadline_at_ms) / 1000;
    if (overdueS < 1) {
      return [span(E_ETA + sep), span("now", "F_AMB")];
    }
    return [span(E_ETA + sep), span(`+${durFmt(st, overdueS)}`, "F_RED")];
  }
  const elapsedS = Math.max(0, (nowMs - run.started_at_ms) / 1000);
  const fig = durFmt(st, elapsedS);
  return [
    span(E_IDLE + sep),
    paint(grade("duration", "F_PRW", fig, st.colourMode), fig),
  ];
};

const buildPieces = (
  st: Settings,
  run: AgentRunSidecar,
  nowMs: number,
): readonly Piece[] => {
  const repoPiece: Piece = {
    path: "repo",
    drop: 0,
    spans: [span(sanitizeLabel(run.repo), "F_PROJ")],
  };
  const stepPiece: Piece = {
    path: "step",
    drop: 2,
    spans: [span(sanitizeLabel(run.step), "F_CRM")],
  };
  const progressPiece: readonly Piece[] = run.total > 0
    ? [{
      path: "progress",
      drop: 0,
      spans: [span(`${run.completed}/${run.total}`, "F_CYN")],
    }]
    : [];
  const timingPiece: readonly Piece[] = Number.isFinite(nowMs)
    ? [{
      path: "countdown",
      drop: 1,
      spans: countdownSpans(st, run, nowMs),
    }]
    : [];
  return [repoPiece, stepPiece, ...progressPiece, ...timingPiece];
};

const joinPieces = (pieces: readonly Piece[]): readonly Span[] => [
  span(E_RUN),
  ...pieces.flatMap((piece) => [span(SEGMENT_GAP), ...piece.spans]),
];

const fitPieces = (
  st: Settings,
  pieces: readonly Piece[],
  room: number,
  shedRemaining: readonly string[],
): readonly Span[] => {
  const joined = joinPieces(pieces);
  if (width(joined, st.widths) <= room) return joined;
  const [nextShed, ...restShed] = shedRemaining;
  if (nextShed === undefined) return cut(joined, room, st.widths);
  const narrowed = pieces.filter((p) => !hidden([nextShed], p.path));
  return fitPieces(st, narrowed, room, restShed);
};

/** Render one compact status row per active batch run, or `[]` when no runs
 * are active or `hide` contains `"agent-runs"`. */
export function agentRunsLines(
  st: Settings,
  snapshots: readonly AgentRunSnapshot[],
  nowMs: number,
  hide: readonly string[],
  cols: number,
  indent: number = 0,
): Span[][] {
  if (hidden(hide, "agent-runs")) return [];
  const active = selectActiveAgentRuns(snapshots);
  if (active.length === 0) return [];
  const room = Math.max(0, cols - st.rightEdge - indent);
  if (room <= 0) return [];
  const lead: readonly Span[] = indent > 0 ? [span(" ".repeat(indent))] : [];
  return active.flatMap((run): Span[][] => {
    const visible = buildPieces(st, run, nowMs).filter(
      (p) => !hidden(hide, `agent-runs.${p.path}`),
    );
    if (visible.length === 0) return [];
    return [[...lead, ...fitPieces(st, visible, room, RUN_SHED)]];
  });
}

const parseDocSidecar = (raw: unknown): AgentRunSidecar | null => {
  if (isDict(raw) && !("started_at" in raw) && "started_at_ms" in raw) {
    const common = parseCommonFields(raw);
    if (common === null) return null;
    if (!isNonNegFinite(raw.started_at_ms)) return null;
    const deadlineRaw = raw.deadline_at_ms;
    if (
      deadlineRaw !== null &&
      deadlineRaw !== undefined &&
      !isNonNegFinite(deadlineRaw)
    ) {
      return null;
    }
    return {
      ...common,
      started_at_ms: Math.round(raw.started_at_ms),
      deadline_at_ms:
        typeof deadlineRaw === "number" ? Math.round(deadlineRaw) : null,
    };
  }
  return parseAgentRunSidecar(raw);
};

/** Extract validated agent-run snapshots from a status document's
 * `agent_runs` field, ignoring absent or malformed entries cleanly. */
export function docAgentRuns(fig: Dict): readonly AgentRunSnapshot[] {
  const entries = fig.agent_runs;
  if (!Array.isArray(entries)) return [];
  return entries.flatMap((item): readonly AgentRunSnapshot[] => {
    if (isDict(item) && "run" in item) {
      const alive = item.pidAlive;
      if (alive !== undefined && alive !== null && typeof alive !== "boolean") {
        return [];
      }
      const run = parseDocSidecar(item.run);
      return run === null ? [] : [{ run, pidAlive: alive ?? null }];
    }
    const run = parseDocSidecar(item);
    return run === null ? [] : [{ run, pidAlive: null }];
  });
}
