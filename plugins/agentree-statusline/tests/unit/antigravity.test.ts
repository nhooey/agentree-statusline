// Tests for Antigravity transcript folding, quota projection, model badges,
// and multi-row band rendering.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join as pathJoin } from "node:path";

import { modelLabel, modelSpec } from "../../src/cells.ts";
import { DEFAULTS_REL, merge, optionsOf, parseDefaults } from "../../src/config.ts";
import type { Options } from "../../src/options_spec.ts";
import {
  antigravityTranscriptCandidates, decodeToolArg, foldAntigravitySubagent,
  foldAntigravityTranscript, inferEffort, parseJsonlRecords,
  readAntigravityPayload, readAntigravityQuota,
} from "../../src/antigravity_records.ts";
import { renderAntigravityBand } from "../../src/antigravity.ts";

const DEFAULTS_PATH = pathJoin(import.meta.dirname, "..", "..", DEFAULTS_REL);
const DEFAULT_OPTIONS: Options = optionsOf(
  merge([], [], parseDefaults(DEFAULTS_PATH, readFileSync(DEFAULTS_PATH, "utf8"))),
);

test("model badges: Gemini and Orchestrator families render compact 2-cell specs", () => {
  assert.equal(modelLabel("gemini-4-neon-high"), "Neon 4");
  assert.equal(modelSpec("gemini-4-neon-high"), "N⁴");
  assert.equal(modelLabel("Gemini 4 Carbon (Medium)"), "Carbon 4");
  assert.equal(modelSpec("Gemini 4 Carbon (Medium)"), "C⁴");
  assert.equal(modelLabel("Gemini 4 Hydrogen (Low)"), "Hydrogen 4");
  assert.equal(modelSpec("Gemini 4 Hydrogen (Low)"), "H⁴");
  assert.equal(modelLabel("Orchestrator (Carbon)"), "Orchestrator");
  assert.equal(modelSpec("Orchestrator (Carbon)"), "Or");
  // Existing Claude badges stay untouched.
  assert.equal(modelSpec("claude-opus-5-5-high"), "O⁵");
  assert.equal(modelSpec("claude-sonnet-5-5-medium"), "S⁵");
});

test("antigravityTranscriptCandidates: normalizes .gemini/antigravity/brain to antigravity-cli", () => {
  const candidates = antigravityTranscriptCandidates(
    "/app-data/.gemini/antigravity/brain/abc-123/.system_generated/logs/transcript.jsonl",
    "abc-123",
    "/app-data",
  );
  assert.deepEqual(candidates, [
    "/app-data/.gemini/antigravity/brain/abc-123/.system_generated/logs/transcript.jsonl",
    "/app-data/.gemini/antigravity-cli/brain/abc-123/.system_generated/logs/transcript.jsonl",
  ]);
});

test("decodeToolArg and inferEffort: unwraps JSON-encoded strings and parses effort", () => {
  assert.equal(decodeToolArg("\"research\""), "research");
  assert.equal(decodeToolArg("plain"), "plain");
  assert.equal(inferEffort("", "Gemini 4 Carbon (Medium)"), "medium");
  assert.equal(inferEffort("", "gemini-4-neon-xhigh"), "xhigh");
  assert.equal(inferEffort("low", "Gemini 4 Neon (High)"), "low");
});

test("readAntigravityQuota: projects statusLine quota and agy usage --json buckets", () => {
  const now = 1796244000;
  const fromStatusLine = readAntigravityQuota(
    {
      "gemini-5h": {
        remaining_fraction: 0.75,
        reset_time: "2026-12-03T01:46:12Z",
      },
      "gemini-weekly": {
        remaining_fraction: 0.5,
        reset_time: "2026-12-09T20:46:12Z",
      },
    },
    "Gemini 4 Carbon (Medium)",
    now,
  );
  assert.equal(fromStatusLine.limits.session_pct, "25");
  assert.equal(fromStatusLine.limits.weekly_pct, "50");
  assert.ok(fromStatusLine.limits.session_reset.length > 0);

  const fromUsageCmd = readAntigravityQuota(
    {
      command: {
        data: {
          groups: [
            {
              name: "Gemini Models",
              buckets: [
                {
                  id: "gemini-5h",
                  remaining_fraction: 0.6,
                  reset_time: "2026-12-03T02:00:00Z",
                },
                {
                  id: "gemini-weekly",
                  remaining_fraction: 0.8,
                  reset_time: "2026-12-08T18:00:00Z",
                },
              ],
            },
          ],
        },
      },
    },
    "gemini-4-neon-high",
    now,
  );
  assert.equal(fromUsageCmd.limits.session_pct, "40");
  assert.equal(fromUsageCmd.limits.weekly_pct, "20");
});

test("foldAntigravityTranscript and renderAntigravityBand: folds main, subagent, diff, and ETA", () => {
  const childId = "f076e7de-a45f-4ab0-ba1b-9bc1e39cc445";
  const mainJsonl = [
    JSON.stringify({
      step_index: 0,
      source: "USER_EXPLICIT",
      type: "USER_INPUT",
      status: "DONE",
      created_at: "2026-12-02T20:00:00Z",
      content: "<USER_REQUEST>\nAudit the adapter hooks\n</USER_REQUEST>",
    }),
    JSON.stringify({
      step_index: 1,
      source: "MODEL",
      type: "PLANNER_RESPONSE",
      status: "DONE",
      created_at: "2026-12-02T20:00:10Z",
      model: "gemini-4-carbon-medium",
      input_tokens: 20000,
      cache_read_tokens: 0,
      output_tokens: 400,
      content: "Starting audit.\n\n⛳ skills/coding-agent-usage-line-report-eta: ETA 4m",
      tool_calls: [
        {
          name: "invoke_subagent",
          args: {
            Model: "\"flash_lite\"",
            Prompt: "\"Inspect hooks.json\"",
            Role: "\"Hook Scout\"",
            TypeName: "\"research\"",
          },
        },
        {
          name: "edit_file",
          args: { Path: "\"/workspace/README.md\"" },
        },
      ],
    }),
    JSON.stringify({
      step_index: 2,
      source: "MODEL",
      type: "GENERIC",
      status: "DONE",
      created_at: "2026-12-02T20:00:12Z",
      content:
        "Created At: 2026-12-02T20:00:10Z\nCompleted At: 2026-12-02T20:00:12Z\n" +
        `Created the following subagent:\n{\n  "conversationId": "${childId}",\n` +
        `  "logAbsoluteUri": "file:///app-data/.gemini/antigravity-cli/brain/${childId}/.system_generated/logs/transcript.jsonl"\n}`,
    }),
    JSON.stringify({
      step_index: 3,
      source: "MODEL",
      type: "GENERIC",
      status: "DONE",
      created_at: "2026-12-02T20:00:15Z",
      content:
        "Created At: 2026-12-02T20:00:12Z\nCompleted At: 2026-12-02T20:00:15Z\n" +
        "Made 1 replacement in /workspace/README.md starting at line 3 (+12/-4 lines).",
    }),
  ].join("\n");

  const childJsonl = [
    JSON.stringify({
      step_index: 0,
      source: "SYSTEM",
      type: "SYSTEM_MESSAGE",
      status: "DONE",
      created_at: "2026-12-02T20:00:12Z",
      content: "[Message] sender=main content=Inspect hooks.json",
    }),
    JSON.stringify({
      step_index: 1,
      source: "MODEL",
      type: "PLANNER_RESPONSE",
      status: "DONE",
      created_at: "2026-12-02T20:00:20Z",
      model: "gemini-4-hydrogen-low",
      input_tokens: 8000,
      cache_read_tokens: 2000,
      output_tokens: 150,
      content: "Scanning hooks.\n\n⛳ skills/coding-agent-usage-line-report-eta: ETA 2m",
      tool_calls: [{ name: "read_file", args: { Path: "\"/workspace/hooks.json\"" } }],
    }),
  ].join("\n");

  const nowEpoch = Date.UTC(2026, 11, 2, 20, 0, 30) / 1000;
  const childFold = foldAntigravitySubagent(
    childId,
    parseJsonlRecords(childJsonl),
    "gemini-4-hydrogen-low",
  );
  const folded = foldAntigravityTranscript(
    parseJsonlRecords(mainJsonl),
    new Map([[childId, childFold]]),
    "gemini-4-carbon-medium",
    true,
    nowEpoch,
  );

  assert.equal(folded.subagents.length, 1);
  assert.equal(folded.subagents[0].role, "Hook Scout");
  assert.equal(folded.transcript.lines_added, 12);
  assert.equal(folded.transcript.lines_removed, 4);
  assert.equal(folded.transcript.eta[1], 240);
  assert.ok(folded.turns[0].calls === 2);

  const rawPayload = JSON.stringify({
    agent_state: "working",
    conversation_id: "135a3acd-4258-42ce-81b2-88623ab08b89",
    cwd: "/workspace/agent-plugin-adapters",
    workspace: {
      current_dir: "/workspace/agent-plugin-adapters",
      project_dir: "/workspace/agent-plugin-adapters",
    },
    model: {
      id: "gemini-4-carbon-medium",
      display_name: "Gemini 4 Carbon (Medium)",
      effort: "medium",
    },
    context_window: { context_window_size: 1048576 },
    terminal_width: 180,
    transcript_path:
      "/app-data/.gemini/antigravity/brain/135a3acd/.system_generated/logs/transcript.jsonl",
    quota: {
      "gemini-5h": {
        remaining_fraction: 0.85,
        reset_time: "2026-12-02T22:00:00Z",
      },
      "gemini-weekly": {
        remaining_fraction: 0.6,
        reset_time: "2026-12-08T20:00:00Z",
      },
    },
  });

  const parsedMeta = readAntigravityPayload(rawPayload);
  assert.equal(parsedMeta.payload.effort, "medium");

  const rendered = renderAntigravityBand({
    rawPayload,
    mainTranscriptText: mainJsonl,
    childTranscriptTexts: { [childId]: childJsonl },
    git: {
      in_git: true,
      branch: "antigravity-slice",
      dirty: false,
      toplevel: "/workspace/agent-plugin-adapters",
      main_root: "/workspace/agent-plugin-adapters",
      is_worktree: false,
    },
    nowEpoch,
    tz: "UTC",
    homeDir: "/workspace",
    env: {},
    options: DEFAULT_OPTIONS,
    plain: true,
  });

  const lines = rendered.split("\n");
  // Renders 🎮 session root, 🧵 main, 🎤 turn, 🔍 Hook Scout subagent, and 💳 account!
  assert.ok(lines.length >= 5, `expected >= 5 rows, got:\n${rendered}`);
  assert.ok(rendered.includes("Hook Scout"), `missing subagent name:\n${rendered}`);
  assert.ok(rendered.includes("C⁴"), `missing Carbon 4 badge:\n${rendered}`);
  assert.ok(rendered.includes("15٪"), `missing 5h quota:\n${rendered}`);
  assert.ok(rendered.includes("40٪"), `missing weekly quota:\n${rendered}`);
});
