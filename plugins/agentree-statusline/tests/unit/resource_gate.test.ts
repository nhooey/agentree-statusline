// Unit tests for the read-only resource-gate status snapshot parser,
// liveness/staleness checks, row renderer, and Node file/PID edge.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as pathJoin } from "node:path";

import { settings } from "../../src/formatting.ts";
import { join } from "../../src/spans.ts";
import type { Span } from "../../src/spans.ts";
import {
  E_GATE, E_GATE_BLOCK, E_GATE_JOBS, E_GATE_MEM, E_GATE_SLOTS, E_GATE_THERM,
} from "../../src/spec.ts";
import {
  MEMORY_PRESSURES, RECOMMENDED_QOS, RESOURCE_GATE_SCHEMA_VERSION,
  RESOURCE_GATE_STALE_MS, THERMAL_STATES, docResourceGate, formatGateBytes,
  isResourceGateLive, parseResourceGateStatus, resourceGateLine,
  resourceGateStatusPath,
} from "../../src/resource_gate.ts";
import type { ResourceGateStatus } from "../../src/resource_gate.ts";
import {
  isPidAlive, readResourceGateSnapshot,
} from "../../src/resource_gate_node.ts";
import { renderAntigravityBand } from "../../src/antigravity.ts";

const NOW_MS = 1_797_000_000_000;
const ST = settings({}, true, false, 2);

const plainText = (spans: readonly Span[]): string =>
  spans.map((s) => s.text).join("");

const makeRawStatus = (
  overrides: Readonly<Record<string, unknown>> = {},
): Readonly<Record<string, unknown>> => ({
  schema_version: RESOURCE_GATE_SCHEMA_VERSION,
  updated_at_ms: NOW_MS - 1_000,
  started_at_ms: NOW_MS - 60_000,
  daemon_pid: 4242,
  heavy_slots: {
    active: 1,
    limit: 2,
    queued: 0,
    cap_override: null,
    holders: [{ pid: 9001, label: "cargo-build" }],
    queue: [],
  },
  jobserver: {
    in_use: 2,
    available: 4,
    target: 6,
    pool_size: 8,
    cap_override: null,
  },
  telemetry: {
    timestamp_ms: NOW_MS - 1_000,
    memory_pressure: "normal",
    thermal_state: "nominal",
    compressor_bytes: Math.round(1.4 * 1024 ** 3),
    internal_bytes: 12 * 1024 ** 3,
    purgeable_bytes: 2 * 1024 ** 3,
    pageouts: 0,
    swap_used_bytes: 0,
    swap_total_bytes: 4 * 1024 ** 3,
    load_avg_1m: 2.5,
  },
  topology: {
    perf_cores: 10,
    efficiency_cores: 4,
    total_memory_bytes: 36 * 1024 ** 3,
  },
  recommended_qos: "utility",
  admission_blocked_reason: null,
  ...overrides,
});

const mustParse = (raw: unknown): ResourceGateStatus => {
  const parsed = parseResourceGateStatus(raw);
  assert.notEqual(parsed, null);
  return parsed!;
};

test("resourceGateStatusPath follows RESOURCE_GATE_STATUS_FILE > XDG_STATE_HOME > HOME", () => {
  assert.equal(
    resourceGateStatusPath({
      RESOURCE_GATE_STATUS_FILE: "/custom/gate.json",
      XDG_STATE_HOME: "/xdg",
      HOME: "/home/u",
    }),
    "/custom/gate.json",
  );
  assert.equal(
    resourceGateStatusPath({
      RESOURCE_GATE_STATUS_FILE: "  ",
      XDG_STATE_HOME: "/xdg/state/",
      HOME: "/home/u",
    }),
    "/xdg/state/resource-gate/status.json",
  );
  assert.equal(
    resourceGateStatusPath({ HOME: "/home/u/" }),
    "/home/u/.local/state/resource-gate/status.json",
  );
  assert.equal(resourceGateStatusPath({}), null);
});

test("formatGateBytes formats B, K, M, G concisely", () => {
  assert.equal(formatGateBytes(0), "0B");
  assert.equal(formatGateBytes(-10), "0B");
  assert.equal(formatGateBytes(512), "512B");
  assert.equal(formatGateBytes(4 * 1024), "4K");
  assert.equal(formatGateBytes(512 * 1024 ** 2), "512M");
  assert.equal(formatGateBytes(Math.round(1.4 * 1024 ** 3)), "1.4G");
  assert.equal(formatGateBytes(12 * 1024 ** 3), "12G");
});

test("parseResourceGateStatus accepts valid v1 JSON and object inputs", () => {
  const raw = makeRawStatus();
  const fromObj = mustParse(raw);
  const fromJson = mustParse(JSON.stringify(raw));
  assert.deepEqual(fromJson, fromObj);
  assert.equal(fromObj.schema_version, 1);
  assert.equal(fromObj.daemon_pid, 4242);
  assert.equal(fromObj.heavy_slots.active, 1);
  assert.equal(fromObj.jobserver.target, 6);
  assert.equal(fromObj.telemetry.memory_pressure, "normal");
  assert.equal(fromObj.telemetry.thermal_state, "nominal");
  assert.equal(fromObj.recommended_qos, "utility");
  assert.equal(fromObj.admission_blocked_reason, null);
  assert.ok(MEMORY_PRESSURES.includes(fromObj.telemetry.memory_pressure));
  assert.ok(THERMAL_STATES.includes(fromObj.telemetry.thermal_state));
  assert.ok(RECOMMENDED_QOS.includes(fromObj.recommended_qos));
});

test("parseResourceGateStatus rejects malformed JSON, wrong schema_version, and bad fields", () => {
  assert.equal(parseResourceGateStatus("{not valid json"), null);
  assert.equal(parseResourceGateStatus(""), null);
  assert.equal(parseResourceGateStatus(null), null);
  assert.equal(parseResourceGateStatus(42), null);
  assert.equal(parseResourceGateStatus([]), null);
  assert.equal(parseResourceGateStatus(makeRawStatus({ schema_version: 2 })), null);
  assert.equal(parseResourceGateStatus(makeRawStatus({ daemon_pid: 0 })), null);
  assert.equal(parseResourceGateStatus(makeRawStatus({ daemon_pid: -5 })), null);
  assert.equal(parseResourceGateStatus(makeRawStatus({ daemon_pid: 1.5 })), null);
  assert.equal(parseResourceGateStatus(makeRawStatus({ recommended_qos: "realtime" })), null);
  assert.equal(
    parseResourceGateStatus(
      makeRawStatus({
        telemetry: { ...(makeRawStatus().telemetry as Record<string, unknown>), memory_pressure: "high" },
      }),
    ),
    null,
  );
  assert.equal(
    parseResourceGateStatus(
      makeRawStatus({
        telemetry: { ...(makeRawStatus().telemetry as Record<string, unknown>), thermal_state: "hot" },
      }),
    ),
    null,
  );
  assert.equal(
    parseResourceGateStatus(
      makeRawStatus({
        heavy_slots: { active: -1, limit: 2, queued: 0, cap_override: null },
      }),
    ),
    null,
  );
  assert.equal(
    parseResourceGateStatus(makeRawStatus({ jobserver: null })),
    null,
  );
  assert.equal(
    parseResourceGateStatus(makeRawStatus({ admission_blocked_reason: 123 })),
    null,
  );
  assert.equal(docResourceGate({}), null);
  assert.notEqual(docResourceGate({ resource_gate: makeRawStatus() }), null);
});

test("resourceGateLine renders normal active state with healthy colours", () => {
  const status = mustParse(makeRawStatus());
  const spans = resourceGateLine(ST, status, NOW_MS, true, [], 120);
  const text = plainText(spans);
  assert.equal(
    text,
    `${E_GATE}  ${E_GATE_JOBS} 2/6  ${E_GATE_SLOTS} 1/2  ${E_GATE_MEM} normal cmp 1.4G swp 0B  ${E_GATE_THERM} nominal`,
  );
  const jobSpan = spans.find((s) => s.text === "2/6");
  const slotSpan = spans.find((s) => s.text === "1/2");
  const pressSpan = spans.find((s) => s.text === "normal");
  const thermSpan = spans.find((s) => s.text === "nominal");
  assert.equal(jobSpan?.colour, "F_GRN");
  assert.equal(slotSpan?.colour, "F_GRN");
  assert.equal(pressSpan?.colour, "F_GRN");
  assert.equal(thermSpan?.colour, "F_GRN");
  assert.ok(join(spans, false, false, true).length > text.length);
});

test("resourceGateLine renders queued + elevated pressure/thermal + blocked reason", () => {
  const raw = makeRawStatus({
    heavy_slots: { active: 2, limit: 2, queued: 3, cap_override: 2, holders: [], queue: [] },
    jobserver: { in_use: 6, available: 0, target: 6, pool_size: 8, cap_override: 6 },
    telemetry: {
      timestamp_ms: NOW_MS - 500,
      memory_pressure: "warning",
      thermal_state: "serious",
      compressor_bytes: Math.round(6.2 * 1024 ** 3),
      internal_bytes: 20 * 1024 ** 3,
      purgeable_bytes: 1024 ** 3,
      pageouts: 42,
      swap_used_bytes: Math.round(2.1 * 1024 ** 3),
      swap_total_bytes: 4 * 1024 ** 3,
      load_avg_1m: 14.2,
    },
    recommended_qos: "background",
    admission_blocked_reason: "memory_pressure",
  });
  const status = mustParse(raw);
  const spans = resourceGateLine(ST, status, NOW_MS, true, [], 140);
  const text = plainText(spans);
  assert.equal(
    text,
    `${E_GATE}  ${E_GATE_JOBS} 6/6  ${E_GATE_SLOTS} 2/2 +3q  ${E_GATE_MEM} warning cmp 6.2G swp 2.1G  ${E_GATE_THERM} serious  ${E_GATE_BLOCK} memory_pressure`,
  );
  assert.equal(spans.find((s) => s.text === "6/6")?.colour, "F_RED");
  assert.equal(spans.find((s) => s.text === "2/2")?.colour, "F_RED");
  const qSpan = spans.find((s) => s.text === " +3q");
  assert.equal(qSpan?.colour, "F_AMB");
  assert.equal(qSpan?.bold, true);
  assert.equal(spans.find((s) => s.text === "warning")?.colour, "F_AMB");
  assert.equal(spans.find((s) => s.text === "2.1G")?.colour, "F_AMB");
  const thermSpan = spans.find((s) => s.text === "serious");
  assert.equal(thermSpan?.colour, "F_AMB");
  assert.equal(thermSpan?.bold, true);
  assert.equal(spans.find((s) => s.text === "memory_pressure")?.colour, "F_RED");
});

test("resourceGateLine handles critical pressure and critical thermal state", () => {
  const status = mustParse(
    makeRawStatus({
      telemetry: {
        ...(makeRawStatus().telemetry as Record<string, unknown>),
        memory_pressure: "critical",
        thermal_state: "critical",
        swap_used_bytes: 3 * 1024 ** 3,
      },
    }),
  );
  const spans = resourceGateLine(ST, status, NOW_MS, true, [], 140);
  assert.equal(spans.find((s) => s.text === "critical" && !s.bold)?.colour, "F_RED");
  assert.equal(spans.find((s) => s.text === "critical" && s.bold)?.colour, "F_RED");
  assert.equal(spans.find((s) => s.text === "3G")?.colour, "F_RED");
});

test("resourceGateLine hides cleanly on offline, stale, dead PID, or hide path", () => {
  const status = mustParse(makeRawStatus());
  assert.deepEqual(resourceGateLine(ST, null, NOW_MS, true, [], 120), []);
  assert.deepEqual(resourceGateLine(ST, status, NOW_MS, false, [], 120), []);
  assert.equal(isResourceGateLive(status, NOW_MS, false), false);
  assert.equal(isResourceGateLive(status, NOW_MS + RESOURCE_GATE_STALE_MS + 1, true), false);
  assert.deepEqual(
    resourceGateLine(ST, status, NOW_MS + RESOURCE_GATE_STALE_MS + 1, true, [], 120),
    [],
  );
  // pidAlive === null (Claude Code hook edge) still respects staleness
  assert.equal(isResourceGateLive(status, NOW_MS, null), true);
  assert.equal(isResourceGateLive(status, NOW_MS + RESOURCE_GATE_STALE_MS + 1, null), false);
  // Hidden via config hide path
  assert.deepEqual(resourceGateLine(ST, status, NOW_MS, true, ["resource-gate"], 120), []);
  const noTherm = plainText(
    resourceGateLine(ST, status, NOW_MS, true, ["resource-gate.thermal"], 120),
  );
  assert.ok(!noTherm.includes(E_GATE_THERM));
  assert.ok(noTherm.includes(E_GATE_JOBS));
});

test("resourceGateLine respects markSpacing, indent, and narrow terminal shedding", () => {
  const status = mustParse(
    makeRawStatus({ admission_blocked_reason: "thermal_critical" }),
  );
  const tight = settings({}, false, false, 2);
  const compact = plainText(resourceGateLine(tight, status, NOW_MS, true, [], 140, 2));
  assert.ok(compact.startsWith(`  ${E_GATE}  ${E_GATE_JOBS}2/6`));

  // Narrow width sheds blocked and memory.detail before core jobserver/slots
  const narrow = plainText(resourceGateLine(ST, status, NOW_MS, true, [], 48));
  assert.ok(narrow.includes(`${E_GATE_JOBS} 2/6`));
  assert.ok(!narrow.includes("thermal_critical"));
});

test("Node edge readResourceGateSnapshot handles live PID, dead PID, missing, and malformed files", () => {
  const dir = mkdtempSync(pathJoin(tmpdir(), "resource-gate-test-"));
  try {
    const missing = pathJoin(dir, "missing.json");
    assert.equal(readResourceGateSnapshot({ RESOURCE_GATE_STATUS_FILE: missing }), null);

    const malformed = pathJoin(dir, "bad.json");
    writeFileSync(malformed, "{broken", "utf8");
    assert.equal(readResourceGateSnapshot({ RESOURCE_GATE_STATUS_FILE: malformed }), null);

    const livePath = pathJoin(dir, "live.json");
    writeFileSync(
      livePath,
      JSON.stringify(makeRawStatus({ daemon_pid: process.pid })),
      "utf8",
    );
    const liveSnap = readResourceGateSnapshot({ RESOURCE_GATE_STATUS_FILE: livePath });
    assert.notEqual(liveSnap, null);
    assert.equal(liveSnap?.pidAlive, true);
    assert.equal(liveSnap?.status.daemon_pid, process.pid);

    const deadPid = 999_999_999;
    assert.equal(isPidAlive(deadPid), false);
    assert.equal(isPidAlive(0), false);
    assert.equal(isPidAlive(-1), false);
    const deadPath = pathJoin(dir, "dead.json");
    writeFileSync(
      deadPath,
      JSON.stringify(makeRawStatus({ daemon_pid: deadPid })),
      "utf8",
    );
    const deadSnap = readResourceGateSnapshot({ RESOURCE_GATE_STATUS_FILE: deadPath });
    assert.notEqual(deadSnap, null);
    assert.equal(deadSnap?.pidAlive, false);
    assert.deepEqual(
      resourceGateLine(ST, deadSnap!.status, NOW_MS, deadSnap!.pidAlive, [], 120),
      [],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("renderAntigravityBand includes resource-gate row when live and hides when offline", () => {
  const baseInput = {
    rawPayload: JSON.stringify({
      agent_state: "idle",
      cwd: "/tmp/demo",
      workspace: { current_dir: "/tmp/demo", project_dir: "/tmp/demo" },
      terminal_width: 120,
      model: { id: "claude-opus-4-6", display_name: "Opus 4.6" },
    }),
    mainTranscriptText: null,
    childTranscriptTexts: {},
    git: {
      in_git: false,
      branch: "",
      dirty: false,
      toplevel: "",
      main_root: "",
      is_worktree: false,
    },
    nowEpoch: NOW_MS / 1000,
    tz: "UTC",
    homeDir: "/tmp",
    env: {},
    options: {
      hide: [],
      markSpacing: true,
      subscriptDecimals: false,
      rightEdge: 2,
      finishedWithin: 120,
      rows: {
        turn: { place: "above" as const, live: "running" as const, transcript: true },
        agent: { place: "above" as const, live: "always" as const, transcript: false },
        session: { place: "above" as const, live: "always" as const, transcript: false },
        tag: { place: "footer" as const, live: "never" as const, transcript: true },
        account: { place: "footer" as const, live: "always" as const, transcript: false },
        subagents: { place: "above" as const, live: "always" as const, transcript: true },
        "agent-run": { place: "footer" as const, live: "never" as const, transcript: true },
        compact: { place: "footer" as const, live: "never" as const, transcript: true },
      },
    },
    plain: true,
  };

  const withoutGate = renderAntigravityBand(baseInput);
  assert.ok(!withoutGate.includes(E_GATE));

  const withLiveGate = renderAntigravityBand({
    ...baseInput,
    resourceGate: { status: mustParse(makeRawStatus()), pidAlive: true },
  });
  assert.ok(withLiveGate.includes(`${E_GATE}  ${E_GATE_JOBS} 2/6`));

  const withDeadGate = renderAntigravityBand({
    ...baseInput,
    resourceGate: { status: mustParse(makeRawStatus()), pidAlive: false },
  });
  assert.ok(!withDeadGate.includes(E_GATE));
});
