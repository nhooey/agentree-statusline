// Read-only resource-gating status snapshot parser and row renderer.
//
// Reads the parsed JSON snapshot written atomically by `resource-gate daemon`
// and formats a compact status row styled consistently with the rest of
// agentree-statusline. Pure core: zero I/O, zero process calls, zero clocks.
import {
  E_GATE, E_GATE_BLOCK, E_GATE_JOBS, E_GATE_MEM, E_GATE_SLOTS, E_GATE_THERM,
} from "./spec.ts";
import type { Settings } from "./formatting.ts";
import { stripEnd } from "./exact.ts";
import { hidden } from "./grid.ts";
import type { Piece } from "./grid.ts";
import { isDict } from "./py.ts";
import type { Dict } from "./py.ts";
import { cut, span, width } from "./spans.ts";
import type { Span } from "./spans.ts";

export const RESOURCE_GATE_SCHEMA_VERSION = 1;
export const RESOURCE_GATE_STALE_MS = 30_000;

export const MEMORY_PRESSURES = ["normal", "warning", "critical"] as const;
type MemoryPressure = (typeof MEMORY_PRESSURES)[number];

export const THERMAL_STATES = ["nominal", "fair", "serious", "critical"] as const;
type ThermalState = (typeof THERMAL_STATES)[number];

export const RECOMMENDED_QOS = ["utility", "background"] as const;
type RecommendedQos = (typeof RECOMMENDED_QOS)[number];

type ResourceGateHeavySlots = {
  readonly active: number;
  readonly limit: number;
  readonly queued: number;
  readonly cap_override: number | null;
};

type ResourceGateJobserver = {
  readonly in_use: number;
  readonly available: number;
  readonly target: number;
  readonly pool_size: number;
  readonly cap_override: number | null;
};

type ResourceGateTelemetry = {
  readonly timestamp_ms: number;
  readonly memory_pressure: MemoryPressure;
  readonly thermal_state: ThermalState;
  readonly compressor_bytes: number;
  readonly internal_bytes: number;
  readonly purgeable_bytes: number;
  readonly pageouts: number;
  readonly swap_used_bytes: number;
  readonly swap_total_bytes: number;
  readonly load_avg_1m: number;
};

type ResourceGateTopology = {
  readonly perf_cores: number;
  readonly efficiency_cores: number;
  readonly total_memory_bytes: number;
};

export type ResourceGateStatus = {
  readonly schema_version: typeof RESOURCE_GATE_SCHEMA_VERSION;
  readonly updated_at_ms: number;
  readonly started_at_ms: number;
  readonly daemon_pid: number;
  readonly heavy_slots: ResourceGateHeavySlots;
  readonly jobserver: ResourceGateJobserver;
  readonly telemetry: ResourceGateTelemetry;
  readonly topology: ResourceGateTopology;
  readonly recommended_qos: RecommendedQos;
  readonly admission_blocked_reason: string | null;
};

export type ResourceGateEnv = {
  readonly RESOURCE_GATE_STATUS_FILE?: string;
  readonly XDG_STATE_HOME?: string;
  readonly HOME?: string;
};

export type ResourceGateSnapshot = {
  readonly status: ResourceGateStatus;
  readonly pidAlive: boolean | null;
};

/** Resolve the status.json path from environment variables:
 * `${RESOURCE_GATE_STATUS_FILE:-${XDG_STATE_HOME:-$HOME/.local/state}/resource-gate/status.json}`.
 * Returns null when none of the variables provide a base path. */
export function resourceGateStatusPath(env: ResourceGateEnv): string | null {
  const explicit = env.RESOURCE_GATE_STATUS_FILE?.trim();
  if (explicit) return explicit;
  const xdg = env.XDG_STATE_HOME?.trim();
  if (xdg) return `${stripEnd(xdg, "/")}/resource-gate/status.json`;
  const home = env.HOME?.trim();
  if (home) return `${stripEnd(home, "/")}/.local/state/resource-gate/status.json`;
  return null;
}

const isNonNegFinite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v) && v >= 0;

const isNonNegInt = (v: unknown): v is number =>
  isNonNegFinite(v) && Number.isInteger(v);

const isPosInt = (v: unknown): v is number =>
  isNonNegInt(v) && v > 0;

const parseOptionalNonNegInt = (v: unknown): number | null | undefined => {
  if (v === null || v === undefined) return null;
  return isNonNegInt(v) ? v : undefined;
};

const parseMember = <T extends string>(
  v: unknown,
  allowed: readonly T[],
): T | null =>
  typeof v === "string" && (allowed as readonly string[]).includes(v)
    ? (v as T)
    : null;

const parseHeavySlots = (raw: unknown): ResourceGateHeavySlots | null => {
  if (!isDict(raw)) return null;
  const { active, limit, queued, cap_override } = raw;
  const cap = parseOptionalNonNegInt(cap_override);
  if (!isNonNegInt(active) || !isNonNegInt(limit) || !isNonNegInt(queued) || cap === undefined) {
    return null;
  }
  return { active, limit, queued, cap_override: cap };
};

const parseJobserver = (raw: unknown): ResourceGateJobserver | null => {
  if (!isDict(raw)) return null;
  const { in_use, available, target, pool_size, cap_override } = raw;
  const cap = parseOptionalNonNegInt(cap_override);
  if (
    !isNonNegInt(in_use) ||
    !isNonNegInt(available) ||
    !isNonNegInt(target) ||
    !isNonNegInt(pool_size) ||
    cap === undefined
  ) {
    return null;
  }
  return { in_use, available, target, pool_size, cap_override: cap };
};

const parseTelemetry = (raw: unknown): ResourceGateTelemetry | null => {
  if (!isDict(raw)) return null;
  const memory_pressure = parseMember(raw.memory_pressure, MEMORY_PRESSURES);
  const thermal_state = parseMember(raw.thermal_state, THERMAL_STATES);
  if (
    memory_pressure === null ||
    thermal_state === null ||
    !isNonNegFinite(raw.timestamp_ms) ||
    !isNonNegFinite(raw.compressor_bytes) ||
    !isNonNegFinite(raw.internal_bytes) ||
    !isNonNegFinite(raw.purgeable_bytes) ||
    !isNonNegFinite(raw.pageouts) ||
    !isNonNegFinite(raw.swap_used_bytes) ||
    !isNonNegFinite(raw.swap_total_bytes) ||
    !isNonNegFinite(raw.load_avg_1m)
  ) {
    return null;
  }
  return {
    timestamp_ms: raw.timestamp_ms,
    memory_pressure,
    thermal_state,
    compressor_bytes: raw.compressor_bytes,
    internal_bytes: raw.internal_bytes,
    purgeable_bytes: raw.purgeable_bytes,
    pageouts: raw.pageouts,
    swap_used_bytes: raw.swap_used_bytes,
    swap_total_bytes: raw.swap_total_bytes,
    load_avg_1m: raw.load_avg_1m,
  };
};

const parseTopology = (raw: unknown): ResourceGateTopology | null => {
  if (!isDict(raw)) return null;
  if (
    !isNonNegInt(raw.perf_cores) ||
    !isNonNegInt(raw.efficiency_cores) ||
    !isNonNegFinite(raw.total_memory_bytes)
  ) {
    return null;
  }
  return {
    perf_cores: raw.perf_cores,
    efficiency_cores: raw.efficiency_cores,
    total_memory_bytes: raw.total_memory_bytes,
  };
};

const decodeJsonOrValue = (raw: unknown): unknown => {
  if (typeof raw !== "string") return raw;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
};

/** Parse and validate a `resource-gate` `status.json` string or object.
 * Returns null when malformed, wrong schema version, or missing required fields. */
export function parseResourceGateStatus(raw: unknown): ResourceGateStatus | null {
  const val = decodeJsonOrValue(raw);
  if (!isDict(val)) return null;
  if (val.schema_version !== RESOURCE_GATE_SCHEMA_VERSION) return null;
  if (
    !isNonNegFinite(val.updated_at_ms) ||
    !isNonNegFinite(val.started_at_ms) ||
    !isPosInt(val.daemon_pid)
  ) {
    return null;
  }
  const heavy_slots = parseHeavySlots(val.heavy_slots);
  const jobserver = parseJobserver(val.jobserver);
  const telemetry = parseTelemetry(val.telemetry);
  const topology = parseTopology(val.topology);
  const recommended_qos = parseMember(val.recommended_qos, RECOMMENDED_QOS);
  if (
    heavy_slots === null ||
    jobserver === null ||
    telemetry === null ||
    topology === null ||
    recommended_qos === null
  ) {
    return null;
  }
  const reason = val.admission_blocked_reason;
  if (reason !== null && reason !== undefined && typeof reason !== "string") {
    return null;
  }
  return {
    schema_version: RESOURCE_GATE_SCHEMA_VERSION,
    updated_at_ms: val.updated_at_ms,
    started_at_ms: val.started_at_ms,
    daemon_pid: val.daemon_pid,
    heavy_slots,
    jobserver,
    telemetry,
    topology,
    recommended_qos,
    admission_blocked_reason:
      typeof reason === "string" && reason.trim().length > 0 ? reason.trim() : null,
  };
}

/** Whether a parsed snapshot represents a live, fresh `resource-gate` daemon.
 * Hides cleanly if `pidAlive === false` or `updated_at_ms` is older than `staleMs`. */
export function isResourceGateLive(
  status: ResourceGateStatus,
  nowMs: number,
  pidAlive: boolean | null,
  staleMs: number = RESOURCE_GATE_STALE_MS,
): boolean {
  if (pidAlive === false) return false;
  if (!Number.isFinite(nowMs) || !Number.isFinite(staleMs) || staleMs < 0) return false;
  return nowMs - status.updated_at_ms <= staleMs;
}

const BYTE_UNITS: readonly (readonly [number, string])[] = [
  [1024 ** 3, "G"],
  [1024 ** 2, "M"],
  [1024, "K"],
];

/** Compact binary byte count for compressor/swap telemetry (e.g. `0B`, `512M`, `1.4G`). */
export function formatGateBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0B";
  const unit = BYTE_UNITS.find(([threshold]) => bytes >= threshold);
  if (unit === undefined) return `${Math.round(bytes)}B`;
  const [scale, suffix] = unit;
  const scaled = bytes / scale;
  const formatted = scaled >= 10 ? String(Math.round(scaled)) : scaled.toFixed(1).replace(/\.0$/, "");
  return `${formatted}${suffix}`;
}

const jobserverColour = (j: ResourceGateJobserver): string => {
  if (j.target === 0) return j.in_use > 0 ? "F_RED" : "F_GRN";
  const ratio = j.in_use / j.target;
  if (ratio >= 1) return "F_RED";
  if (ratio >= 0.75) return "F_AMB";
  return "F_GRN";
};

const heavySlotsColour = (h: ResourceGateHeavySlots): string => {
  if (h.queued > 0) return "F_RED";
  if (h.limit === 0) return h.active > 0 ? "F_RED" : "F_GRN";
  const ratio = h.active / h.limit;
  if (ratio >= 1) return "F_RED";
  if (ratio >= 0.75) return "F_AMB";
  return "F_GRN";
};

const pressureColour = (p: MemoryPressure): string => {
  switch (p) {
    case "normal":
      return "F_GRN";
    case "warning":
      return "F_AMB";
    case "critical":
      return "F_RED";
    default: {
      const exhaustive: never = p;
      return exhaustive;
    }
  }
};

const thermalStyle = (t: ThermalState): { readonly colour: string; readonly bold: boolean } => {
  switch (t) {
    case "nominal":
      return { colour: "F_GRN", bold: false };
    case "fair":
      return { colour: "F_AMB", bold: false };
    case "serious":
      return { colour: "F_AMB", bold: true };
    case "critical":
      return { colour: "F_RED", bold: true };
    default: {
      const exhaustive: never = t;
      return exhaustive;
    }
  }
};

const swapColour = (t: ResourceGateTelemetry): { readonly colour: string; readonly dim: boolean } => {
  if (t.memory_pressure === "critical") return { colour: "F_RED", dim: false };
  if (t.swap_total_bytes > 0 && t.swap_used_bytes / t.swap_total_bytes >= 0.75) {
    return { colour: "F_RED", dim: false };
  }
  if (t.swap_used_bytes > 0) return { colour: "F_AMB", dim: false };
  return { colour: "F_CRM", dim: true };
};

const compressorColour = (p: MemoryPressure): string =>
  p === "critical" ? "F_RED" : p === "warning" ? "F_AMB" : "F_TUP";

const SEGMENT_GAP = "  ";

/** Shed order when the terminal is narrower than the full resource-gate row. */
const GATE_SHED: readonly string[] = [
  "blocked",
  "memory.detail",
  "thermal",
  "memory.pressure",
  "slots",
];

const buildPieces = (st: Settings, status: ResourceGateStatus): readonly Piece[] => {
  const sep = st.markSp;
  const { jobserver, heavy_slots, telemetry, admission_blocked_reason } = status;
  const therm = thermalStyle(telemetry.thermal_state);
  const swp = swapColour(telemetry);

  const jobPiece: Piece = {
    path: "jobserver",
    drop: 0,
    spans: [
      span(E_GATE_JOBS + sep),
      span(`${jobserver.in_use}/${jobserver.target}`, jobserverColour(jobserver)),
    ],
  };

  const slotSpans: readonly Span[] = [
    span(E_GATE_SLOTS + sep),
    span(`${heavy_slots.active}/${heavy_slots.limit}`, heavySlotsColour(heavy_slots)),
    ...(heavy_slots.queued > 0
      ? [span(` +${heavy_slots.queued}q`, "F_AMB", false, true)]
      : []),
  ];
  const slotPiece: Piece = { path: "slots", drop: 1, spans: slotSpans };

  const memPressurePiece: Piece = {
    path: "memory.pressure",
    drop: 2,
    spans: [
      span(E_GATE_MEM + sep),
      span(telemetry.memory_pressure, pressureColour(telemetry.memory_pressure)),
    ],
  };

  const memDetailPiece: Piece = {
    path: "memory.detail",
    drop: 4,
    spans: [
      span("cmp ", "F_CRM", true),
      span(formatGateBytes(telemetry.compressor_bytes), compressorColour(telemetry.memory_pressure)),
      span(" swp ", "F_CRM", true),
      span(formatGateBytes(telemetry.swap_used_bytes), swp.colour, swp.dim),
    ],
  };

  const thermPiece: Piece = {
    path: "thermal",
    drop: 3,
    spans: [
      span(E_GATE_THERM + sep),
      span(telemetry.thermal_state, therm.colour, false, therm.bold),
    ],
  };

  const blockedPiece: readonly Piece[] = admission_blocked_reason !== null
    ? [{
      path: "blocked",
      drop: 5,
      spans: [
        span(E_GATE_BLOCK + sep),
        span(admission_blocked_reason, "F_RED"),
      ],
    }]
    : [];

  return [
    jobPiece,
    slotPiece,
    memPressurePiece,
    memDetailPiece,
    thermPiece,
    ...blockedPiece,
  ];
};

const joinPieces = (pieces: readonly Piece[]): readonly Span[] => {
  const head: readonly Span[] = [span(E_GATE)];
  const body = pieces.flatMap((piece, idx) => {
    const prev = idx > 0 ? pieces[idx - 1] : undefined;
    const joiner = prev?.path === "memory.pressure" && piece.path === "memory.detail"
      ? " "
      : SEGMENT_GAP;
    return [span(joiner), ...piece.spans];
  });
  return [...head, ...body];
};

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

/** Render the resource-gate status row as `Span[]`, or `[]` when offline,
 * stale, dead, malformed, or hidden via `hide: ["resource-gate"]`. */
export function resourceGateLine(
  st: Settings,
  status: ResourceGateStatus | null,
  nowMs: number,
  pidAlive: boolean | null,
  hide: readonly string[],
  cols: number,
  indent: number = 0,
  staleMs: number = RESOURCE_GATE_STALE_MS,
): Span[] {
  if (status === null) return [];
  if (!isResourceGateLive(status, nowMs, pidAlive, staleMs)) return [];
  if (hidden(hide, "resource-gate")) return [];
  const visible = buildPieces(st, status).filter(
    (p) => !hidden(hide, `resource-gate.${p.path}`),
  );
  if (visible.length === 0) return [];
  const room = Math.max(0, cols - st.rightEdge - indent);
  if (room <= 0) return [];
  const lead: readonly Span[] = indent > 0 ? [span(" ".repeat(indent))] : [];
  return [...lead, ...fitPieces(st, visible, room, GATE_SHED)];
}

/** Extract a validated `ResourceGateStatus` from a status document's
 * `resource_gate` field, or null when absent or invalid. */
export function docResourceGate(fig: Dict): ResourceGateStatus | null {
  return parseResourceGateStatus(fig.resource_gate);
}
