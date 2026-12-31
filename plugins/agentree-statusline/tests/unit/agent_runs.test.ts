// Unit tests for the structured progress sidecar parser, active-run selector,
// row renderer, document extractor, and Node directory/PID edge.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as pathJoin } from "node:path";

import { settings, visWidth } from "../../src/formatting.ts";
import { join } from "../../src/spans.ts";
import type { Span } from "../../src/spans.ts";
import { E_ETA, E_IDLE, E_RUN } from "../../src/spec.ts";
import {
  agentRunsDir, agentRunsLines, docAgentRuns, isAgentRunActive,
  parseAgentRunSidecar, selectActiveAgentRuns,
} from "../../src/agent_runs.ts";
import type {
  AgentRunsEnv, AgentRunSidecar, AgentRunSnapshot,
} from "../../src/agent_runs.ts";
import { readAgentRunSnapshots } from "../../src/agent_runs_node.ts";
import { renderAntigravityBand } from "../../src/antigravity.ts";

// 2026-12-30T18:00:00.000Z
const NOW_MS = Date.UTC(2026, 11, 30, 18, 0, 0);
const ST = settings({}, true, false, 2);

const plainText = (spans: readonly Span[]): string =>
  spans.map((s) => s.text).join("");

const makeRawSidecar = (
  overrides: Readonly<Record<string, unknown>> = {},
): Readonly<Record<string, unknown>> => ({
  repo: "owner/alpha",
  step: "nix flake check",
  pid: 4242,
  started_at: "2026-12-30T17:59:15Z",
  deadline_at: "2026-12-30T18:12:00Z",
  completed: 3,
  total: 8,
  ...overrides,
});

const mustParse = (raw: unknown, fallbackRunId?: string): AgentRunSidecar => {
  const parsed = parseAgentRunSidecar(raw, fallbackRunId);
  assert.notEqual(parsed, null);
  return parsed!;
};

test("agentRunsDir follows XDG_STATE_HOME > HOME/.local/state > null", () => {
  const envs: readonly (readonly [AgentRunsEnv, string | null])[] = [
    [
      { XDG_STATE_HOME: "/xdg/state/", HOME: "/home/u" },
      "/xdg/state/agent-runs",
    ],
    [
      { XDG_STATE_HOME: "   ", HOME: "/home/u/" },
      "/home/u/.local/state/agent-runs",
    ],
    [{ HOME: "/home/u" }, "/home/u/.local/state/agent-runs"],
    [{ XDG_STATE_HOME: " ", HOME: "" }, null],
    [{}, null],
  ];
  for (const [env, expected] of envs) {
    assert.equal(agentRunsDir(env), expected);
  }
});

test("parseAgentRunSidecar accepts RFC 3339, epoch ms/s, and optional fields", () => {
  const raw = makeRawSidecar();
  const fromObj = mustParse(raw, "cascade-01");
  const fromJson = mustParse(JSON.stringify(raw), "cascade-01");
  assert.deepEqual(fromJson, fromObj);
  assert.equal(fromObj.run_id, "cascade-01");
  assert.equal(fromObj.repo, "owner/alpha");
  assert.equal(fromObj.step, "nix flake check");
  assert.equal(fromObj.pid, 4242);
  assert.equal(fromObj.started_at_ms, NOW_MS - 45_000);
  assert.equal(fromObj.deadline_at_ms, NOW_MS + 12 * 60_000);
  assert.equal(fromObj.completed, 3);
  assert.equal(fromObj.total, 8);
  assert.equal(fromObj.status, "running");
  assert.equal(fromObj.tool, null);

  // Explicit run_id, tool, timezone offset, fractional seconds, and epoch ms/s
  const withOffsets = mustParse(
    makeRawSidecar({
      run_id: "explicit-run",
      tool: "nix-flake-bump-cascade",
      status: "RUNNING",
      started_at: "2026-12-30T10:59:15.115987-07:00",
      deadline_at: "2026-12-30T23:42:00+05:30",
    }),
    "ignored-stem",
  );
  assert.equal(withOffsets.run_id, "explicit-run");
  assert.equal(withOffsets.tool, "nix-flake-bump-cascade");
  assert.equal(withOffsets.status, "running");
  assert.equal(withOffsets.started_at_ms, NOW_MS - 45_000 + 115);
  assert.equal(withOffsets.deadline_at_ms, NOW_MS + 12 * 60_000);

  // Numeric Unix epoch seconds and milliseconds
  const epochSec = mustParse(
    makeRawSidecar({
      started_at: NOW_MS / 1000 - 30,
      deadline_at: NOW_MS + 60_000,
    }),
  );
  assert.equal(epochSec.started_at_ms, NOW_MS - 30_000);
  assert.equal(epochSec.deadline_at_ms, NOW_MS + 60_000);

  // Null or omitted deadline_at parses cleanly
  const noDeadline = mustParse(makeRawSidecar({ deadline_at: null }));
  assert.equal(noDeadline.deadline_at_ms, null);
  const { deadline_at: _, ...omittedDeadline } = makeRawSidecar();
  assert.equal(mustParse(omittedDeadline).deadline_at_ms, null);

  // completed >= total parses cleanly so isAgentRunActive marks it completed
  const doneRun = mustParse(makeRawSidecar({ completed: 8, total: 8 }));
  assert.equal(doneRun.completed, 8);
  assert.equal(doneRun.total, 8);
  const overRun = mustParse(makeRawSidecar({ completed: 9, total: 8 }));
  assert.equal(overRun.completed, 9);
});

test("parseAgentRunSidecar rejects malformed JSON, invalid timestamps, and bad fields", () => {
  const invalidCases: readonly unknown[] = [
    "{not valid json",
    "",
    null,
    42,
    [],
    makeRawSidecar({ repo: "" }),
    makeRawSidecar({ repo: "   " }),
    makeRawSidecar({ repo: "\x07\x08" }),
    makeRawSidecar({ repo: 123 }),
    makeRawSidecar({ step: "" }),
    makeRawSidecar({ pid: 0 }),
    makeRawSidecar({ pid: -7 }),
    makeRawSidecar({ pid: 3.14 }),
    makeRawSidecar({ pid: "4242" }),
    makeRawSidecar({ started_at: "" }),
    makeRawSidecar({ started_at: "not-a-timestamp" }),
    makeRawSidecar({ started_at: "2026-12-30" }),
    makeRawSidecar({ started_at: "2026-12-30T18:00:00" }),
    makeRawSidecar({ started_at: "2026-02-30T18:00:00Z" }),
    makeRawSidecar({ started_at: -100 }),
    makeRawSidecar({ started_at: Number.NaN }),
    makeRawSidecar({ deadline_at: "bad-deadline" }),
    makeRawSidecar({ deadline_at: "" }),
    makeRawSidecar({ deadline_at: -1 }),
    makeRawSidecar({ deadline_at: true }),
    makeRawSidecar({ completed: -1 }),
    makeRawSidecar({ completed: 1.5 }),
    makeRawSidecar({ total: -2 }),
    makeRawSidecar({ total: 2.5 }),
    makeRawSidecar({ status: "" }),
    makeRawSidecar({ status: 42 }),
    makeRawSidecar({ run_id: "" }),
    makeRawSidecar({ run_id: 99 }),
    makeRawSidecar({ tool: 123 }),
  ];
  for (const input of invalidCases) {
    assert.equal(parseAgentRunSidecar(input), null);
  }
});

test("isAgentRunActive and selectActiveAgentRuns filter dead/completed runs and sort deterministically", () => {
  const activeA = mustParse(
    makeRawSidecar({ started_at: NOW_MS - 60_000, repo: "owner/a" }),
    "run-b",
  );
  const activeB = mustParse(
    makeRawSidecar({ started_at: NOW_MS - 60_000, repo: "owner/b" }),
    "run-a",
  );
  const activeEarlier = mustParse(
    makeRawSidecar({ started_at: NOW_MS - 120_000, repo: "owner/early" }),
    "run-z",
  );
  const indeterminate = mustParse(
    makeRawSidecar({ started_at: NOW_MS - 10_000, completed: 0, total: 0 }),
    "run-indet",
  );
  const completedByCount = mustParse(
    makeRawSidecar({ completed: 5, total: 5 }),
    "run-done-count",
  );
  const completedByStatus = mustParse(
    makeRawSidecar({ status: "completed", completed: 2, total: 5 }),
    "run-done-status",
  );
  const failedRun = mustParse(
    makeRawSidecar({ status: "failed", completed: 2, total: 5 }),
    "run-failed",
  );

  assert.equal(isAgentRunActive(activeA, true), true);
  assert.equal(isAgentRunActive(activeA, null), true);
  assert.equal(isAgentRunActive(activeA, false), false);
  assert.equal(isAgentRunActive(indeterminate, true), true);
  assert.equal(isAgentRunActive(completedByCount, true), false);
  assert.equal(isAgentRunActive(completedByStatus, true), false);
  assert.equal(isAgentRunActive(failedRun, true), false);

  const snapshots: readonly AgentRunSnapshot[] = [
    { run: activeA, pidAlive: true },
    { run: activeB, pidAlive: null },
    { run: activeEarlier, pidAlive: true },
    { run: indeterminate, pidAlive: true },
    { run: activeA, pidAlive: false },
    { run: completedByCount, pidAlive: true },
    { run: completedByStatus, pidAlive: true },
    { run: failedRun, pidAlive: true },
  ];
  const selected = selectActiveAgentRuns(snapshots);
  assert.deepEqual(
    selected.map((r) => r.run_id),
    ["run-z", "run-a", "run-b", "run-indet"],
  );
});

test("agentRunsLines renders active countdown, deadline now/overdue, and elapsed fallback", () => {
  const futureRun = mustParse(makeRawSidecar(), "run-future");
  const linesFuture = agentRunsLines(
    ST,
    [{ run: futureRun, pidAlive: true }],
    NOW_MS,
    [],
    120,
  );
  assert.equal(linesFuture.length, 1);
  const textFuture = plainText(linesFuture[0]);
  assert.equal(
    textFuture,
    `${E_RUN}  owner/alpha  nix flake check  3/8  ${E_ETA} 12m`,
  );
  assert.equal(linesFuture[0].find((s) => s.text === "owner/alpha")?.colour, "F_PROJ");
  assert.equal(linesFuture[0].find((s) => s.text === "nix flake check")?.colour, "F_CRM");
  assert.equal(linesFuture[0].find((s) => s.text === "3/8")?.colour, "F_CYN");
  assert.ok(join(linesFuture[0], false, false, true).length > textFuture.length);

  // At exact deadline -> amber "now"
  const atDeadline = agentRunsLines(
    ST,
    [{ run: futureRun, pidAlive: true }],
    futureRun.deadline_at_ms!,
    [],
    120,
  );
  assert.equal(
    plainText(atDeadline[0]),
    `${E_RUN}  owner/alpha  nix flake check  3/8  ${E_ETA} now`,
  );
  assert.equal(atDeadline[0].find((s) => s.text === "now")?.colour, "F_AMB");

  // Past deadline -> red "+<dur>"
  const overdue = agentRunsLines(
    ST,
    [{ run: futureRun, pidAlive: true }],
    futureRun.deadline_at_ms! + 90_000,
    [],
    120,
  );
  assert.equal(
    plainText(overdue[0]),
    `${E_RUN}  owner/alpha  nix flake check  3/8  ${E_ETA} +1.5m`,
  );
  assert.equal(overdue[0].find((s) => s.text === "+1.5m")?.colour, "F_RED");

  // No deadline -> elapsed duration with E_IDLE
  const noDeadlineRun = mustParse(
    makeRawSidecar({ deadline_at: null, total: 0, completed: 0 }),
    "run-elapsed",
  );
  const elapsedLines = agentRunsLines(
    ST,
    [{ run: noDeadlineRun, pidAlive: true }],
    NOW_MS,
    [],
    120,
  );
  assert.equal(
    plainText(elapsedLines[0]),
    `${E_RUN}  owner/alpha  nix flake check  ${E_IDLE} 45s`,
  );
});

test("agentRunsLines handles hide paths, markSpacing, indent, and narrow terminal shedding", () => {
  const run = mustParse(
    makeRawSidecar({
      repo: "owner/long-repository-name",
      step: "evaluating flake checks",
    }),
    "run-shed",
  );
  const snaps: readonly AgentRunSnapshot[] = [{ run, pidAlive: true }];

  // Whole-scope hiding
  assert.deepEqual(agentRunsLines(ST, snaps, NOW_MS, ["agent-runs"], 120), []);

  // Sub-path hiding
  const noStep = plainText(
    agentRunsLines(ST, snaps, NOW_MS, ["agent-runs.step"], 120)[0],
  );
  assert.ok(!noStep.includes("evaluating flake checks"));
  assert.ok(noStep.includes("3/8"));
  assert.ok(noStep.includes(`${E_ETA} 12m`));

  const noProgress = plainText(
    agentRunsLines(ST, snaps, NOW_MS, ["agent-runs.progress"], 120)[0],
  );
  assert.ok(!noProgress.includes("3/8"));
  assert.ok(noProgress.includes("evaluating flake checks"));

  const noCountdown = plainText(
    agentRunsLines(ST, snaps, NOW_MS, ["agent-runs.countdown"], 120)[0],
  );
  assert.ok(!noCountdown.includes(E_ETA));
  assert.ok(noCountdown.includes("3/8"));

  // markSpacing=false and indent=2
  const tight = settings({}, false, false, 2);
  const tightText = plainText(
    agentRunsLines(tight, snaps, NOW_MS, [], 120, 2)[0],
  );
  assert.equal(
    tightText,
    `  ${E_RUN}  owner/long-repository-name  evaluating flake checks  3/8  ${E_ETA}12m`,
  );

  // Shedding order: countdown shed first, step still present
  const medium = agentRunsLines(ST, snaps, NOW_MS, [], 64)[0];
  const mediumText = plainText(medium);
  assert.ok(mediumText.includes("evaluating flake checks"));
  assert.ok(mediumText.includes("3/8"));
  assert.ok(!mediumText.includes(E_ETA));
  assert.ok(visWidth(mediumText, ST.widths) <= 62);

  // Narrower: both countdown and step shed, repo + progress kept
  const narrow = agentRunsLines(ST, snaps, NOW_MS, [], 40)[0];
  const narrowText = plainText(narrow);
  assert.ok(narrowText.includes("owner/long-repository-name"));
  assert.ok(narrowText.includes("3/8"));
  assert.ok(!narrowText.includes("evaluating"));
  assert.ok(!narrowText.includes(E_ETA));
  assert.ok(visWidth(narrowText, ST.widths) <= 38);

  // Ultra-narrow: truncated cleanly with ellipsis
  const tiny = agentRunsLines(ST, snaps, NOW_MS, [], 18)[0];
  const tinyText = plainText(tiny);
  assert.ok(tinyText.endsWith("…"));
  assert.ok(visWidth(tinyText, ST.widths) <= 16);
});

test("docAgentRuns extracts parsed sidecars, raw wire entries, and snapshots cleanly", () => {
  assert.deepEqual(docAgentRuns({}), []);
  assert.deepEqual(docAgentRuns({ agent_runs: "not-an-array" }), []);

  const parsed = mustParse(makeRawSidecar({ started_at: 50 }), "parsed-small-ms");
  const raw = makeRawSidecar({ repo: "owner/beta" });
  const extracted = docAgentRuns({
    agent_runs: [
      parsed,
      raw,
      { run: parsed, pidAlive: false },
      { repo: "" },
      "bad",
    ],
  });
  assert.equal(extracted.length, 3);
  assert.equal(extracted[0].run.started_at_ms, 50_000);
  assert.equal(extracted[0].pidAlive, null);
  assert.equal(extracted[1].run.repo, "owner/beta");
  assert.equal(extracted[1].pidAlive, null);
  assert.equal(extracted[2].pidAlive, false);
});

test("Node edge readAgentRunSnapshots reads active runs and ignores dead/completed/malformed/non-JSON entries", () => {
  const dir = mkdtempSync(pathJoin(tmpdir(), "agent-runs-test-"));
  try {
    // Missing agent-runs directory and empty env
    assert.deepEqual(readAgentRunSnapshots({ XDG_STATE_HOME: dir }), []);
    assert.deepEqual(readAgentRunSnapshots({}), []);

    const runsDir = pathJoin(dir, "agent-runs");
    mkdirSync(runsDir, { recursive: true });

    // Active run using this test process PID (alive)
    writeFileSync(
      pathJoin(runsDir, "live-cascade.json"),
      JSON.stringify(
        makeRawSidecar({
          repo: "owner/live-repo",
          step: "build checks",
          pid: process.pid,
          completed: 2,
          total: 5,
        }),
      ),
      "utf8",
    );

    // Stale PID run (dead PID)
    writeFileSync(
      pathJoin(runsDir, "stale-run.json"),
      JSON.stringify(
        makeRawSidecar({
          repo: "owner/stale-repo",
          pid: 999_999_999,
        }),
      ),
      "utf8",
    );

    // Completed run (status: completed)
    writeFileSync(
      pathJoin(runsDir, "done-status.json"),
      JSON.stringify(
        makeRawSidecar({
          repo: "owner/done-status",
          pid: process.pid,
          status: "completed",
        }),
      ),
      "utf8",
    );

    // Completed run (completed >= total with omitted status)
    writeFileSync(
      pathJoin(runsDir, "done-count.json"),
      JSON.stringify(
        makeRawSidecar({
          repo: "owner/done-count",
          pid: process.pid,
          completed: 4,
          total: 4,
        }),
      ),
      "utf8",
    );

    // Malformed JSON, invalid schema, dotfiles, non-JSON files, and subdir
    writeFileSync(pathJoin(runsDir, "broken.json"), "{not json", "utf8");
    writeFileSync(
      pathJoin(runsDir, "invalid-schema.json"),
      JSON.stringify({ repo: "", pid: 0 }),
      "utf8",
    );
    writeFileSync(
      pathJoin(runsDir, ".tmp-atomic.json"),
      JSON.stringify(makeRawSidecar({ repo: "owner/dotfile", pid: process.pid })),
      "utf8",
    );
    writeFileSync(pathJoin(runsDir, "notes.txt"), "ignore me", "utf8");
    writeFileSync(
      pathJoin(runsDir, "partial.json.tmp"),
      JSON.stringify(makeRawSidecar({ repo: "owner/tmp", pid: process.pid })),
      "utf8",
    );
    mkdirSync(pathJoin(runsDir, "nested.json"), { recursive: true });

    const snapshots = readAgentRunSnapshots({ XDG_STATE_HOME: dir });
    assert.deepEqual(
      snapshots.map((s) => [s.run.run_id, s.pidAlive]),
      [
        ["done-count", true],
        ["done-status", true],
        ["live-cascade", true],
        ["stale-run", false],
      ],
    );

    const rendered = agentRunsLines(ST, snapshots, NOW_MS, [], 120);
    assert.equal(rendered.length, 1);
    assert.equal(
      plainText(rendered[0]),
      `${E_RUN}  owner/live-repo  build checks  2/5  ${E_ETA} 12m`,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("renderAntigravityBand renders active agent runs and hides stale/completed/hidden runs", () => {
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
      hide: [] as readonly string[],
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

  const withoutRuns = renderAntigravityBand(baseInput);
  assert.ok(!withoutRuns.includes(E_RUN));

  const liveRun = mustParse(
    makeRawSidecar({ repo: "owner/demo", step: "merge test" }),
    "run-1",
  );
  const deadRun = mustParse(
    makeRawSidecar({ repo: "owner/stale", step: "old step" }),
    "run-2",
  );
  const doneRun = mustParse(
    makeRawSidecar({ repo: "owner/done", status: "completed" }),
    "run-3",
  );

  const withRuns = renderAntigravityBand({
    ...baseInput,
    agentRuns: [
      { run: liveRun, pidAlive: true },
      { run: deadRun, pidAlive: false },
      { run: doneRun, pidAlive: true },
    ],
  });
  assert.ok(withRuns.includes(`${E_RUN}  owner/demo  merge test  3/8  ${E_ETA} 12m`));
  assert.ok(!withRuns.includes("owner/stale"));
  assert.ok(!withRuns.includes("owner/done"));

  const hiddenRuns = renderAntigravityBand({
    ...baseInput,
    options: { ...baseInput.options, hide: ["agent-runs"] },
    agentRuns: [{ run: liveRun, pidAlive: true }],
  });
  assert.ok(!hiddenRuns.includes(E_RUN));
});
