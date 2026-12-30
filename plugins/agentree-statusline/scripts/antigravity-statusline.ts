#!/usr/bin/env node
// Antigravity CLI statusLine command and on-demand `/agentree` readout.
//
// Modes:
//   1. Default (statusLine.command): reads Antigravity statusLine JSON from
//      stdin and writes the multi-row ANSI grid to stdout.
//   2. On-demand (`--transcript PATH [--cwd DIR] [--cols N] [--plain]`):
//      folds the named conversation's transcript and its subagents, optionally
//      queries `agy usage --json`, and prints the grid.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join as pathJoin } from "node:path";
import { fileURLToPath } from "node:url";

import { detectGit } from "../src/claude.ts";
import { DEFAULTS_REL, load, optionsOf, parseDefaults } from "../src/config.ts";
import type { ConfigFs, FileStat } from "../src/config.ts";
import {
  antigravityTranscriptCandidates, parseJsonlRecords,
  readAntigravityPayload,
} from "../src/antigravity_records.ts";
import { renderAntigravityBand } from "../src/antigravity.ts";
import { readResourceGateSnapshot } from "../src/resource_gate_node.ts";
import { readAgentRunSnapshots } from "../src/agent_runs_node.ts";

const nodeFs: ConfigFs = {
  async stat(p: string): Promise<FileStat | null> {
    try {
      const s = statSync(p);
      return {
        kind: s.isFile() ? "file" : s.isDirectory() ? "dir" : "other",
        size: s.size,
        mtimeMs: s.mtimeMs,
      };
    } catch {
      return null;
    }
  },
  async read(p: string): Promise<string | null> {
    try {
      return readFileSync(p, "utf8");
    } catch {
      return null;
    }
  },
  async realPath(p: string): Promise<string | null> {
    try {
      return realpathSync(p);
    } catch {
      return null;
    }
  },
};

type CliArgs = {
  readonly transcriptPath: string;
  readonly cwd: string;
  readonly cols: number;
  readonly plain: boolean;
  readonly phaseWorking: boolean;
};

function parseCliArgs(argv: readonly string[]): CliArgs | null {
  if (argv.length === 0) return null;
  const getFlag = (flag: string): string => {
    const idx = argv.indexOf(flag);
    return idx >= 0 && idx + 1 < argv.length ? argv[idx + 1] : "";
  };
  if (argv.includes("-h") || argv.includes("--help")) {
    process.stdout.write(
      "usage: antigravity-statusline.ts [--transcript PATH] [--cwd DIR] [--cols N] [--working] [--plain]\n",
    );
    process.exit(0);
  }
  const transcriptPath = getFlag("--transcript");
  const cwd = getFlag("--cwd") || process.cwd();
  const colsRaw = Number(getFlag("--cols") || process.env.COLUMNS || "120");
  return {
    transcriptPath,
    cwd,
    cols: Number.isFinite(colsRaw) && colsRaw > 0 ? Math.trunc(colsRaw) : 120,
    plain: argv.includes("--plain"),
    phaseWorking: argv.includes("--working"),
  };
}

function readGitSync(cwd: string) {
  return detectGit(async (args) => {
    try {
      const out = execFileSync("git", ["--no-optional-locks", ...args], {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 1500,
      });
      return out.trim();
    } catch {
      return null;
    }
  });
}

function fetchAgyUsageFallback(): unknown {
  try {
    const out = execFileSync("agy", ["usage", "--json"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 3000,
    });
    return JSON.parse(out);
  } catch {
    return null;
  }
}

function discoverChildTranscripts(
  mainText: string | null,
  home: string,
): Readonly<Record<string, string>> {
  if (mainText === null) return {};
  const subRe =
    /Created the following subagent:\s*\{\s*"conversationId":\s*"([^"]+)"(?:,\s*"logAbsoluteUri":\s*"file:\/\/([^"]+)")?/g;
  const entries = [...mainText.matchAll(subRe)].flatMap((m) => {
    const cid = m[1];
    const uriPath = m[2] ?? "";
    const candidates = antigravityTranscriptCandidates(uriPath, cid, home);
    const hit = candidates.find((p) => existsSync(p));
    if (!hit) return [];
    try {
      return [[cid, readFileSync(hit, "utf8")] as const];
    } catch {
      return [];
    }
  });
  return Object.fromEntries(entries);
}

function inferModelFromTranscript(mainText: string | null): string {
  if (!mainText) return "";
  const recs = parseJsonlRecords(mainText);
  for (let i = recs.length - 1; i >= 0; i--) {
    const m = recs[i].model;
    if (typeof m === "string" && m) return m;
  }
  return "";
}

async function main(): Promise<void> {
  const home = process.env.HOME || homedir();
  const pluginRoot = pathJoin(dirname(fileURLToPath(import.meta.url)), "..");
  const defaultsPath = pathJoin(pluginRoot, DEFAULTS_REL);
  const cli = parseCliArgs(process.argv.slice(2));

  const rawPayload = cli === null
    ? readFileSync(0, "utf8")
    : JSON.stringify({
      agent_state: cli.phaseWorking ? "working" : "idle",
      cwd: cli.cwd,
      workspace: { current_dir: cli.cwd, project_dir: cli.cwd },
      terminal_width: cli.cols,
      transcript_path: cli.transcriptPath,
      model: { id: "", display_name: "" },
    });

  const parsedMeta = readAntigravityPayload(rawPayload);
  const workDir = parsedMeta.payload.current_dir || process.cwd();
  const candidates = antigravityTranscriptCandidates(
    parsedMeta.payload.transcript,
    parsedMeta.conversationId,
    home,
  );
  const resolvedTranscript = candidates.find((p) => existsSync(p)) ?? "";
  const mainText = resolvedTranscript ? readFileSync(resolvedTranscript, "utf8") : null;
  const inferredModel = !parsedMeta.payload.model && mainText
    ? inferModelFromTranscript(mainText)
    : "";
  const effectiveRawPayload = inferredModel
    ? JSON.stringify({
      ...(rawPayload.trim() ? JSON.parse(rawPayload) : {}),
      model: { id: inferredModel, display_name: inferredModel },
    })
    : rawPayload;

  const defaults = parseDefaults(
    defaultsPath,
    readFileSync(defaultsPath, "utf8"),
  );
  const [git, foundCfg] = await Promise.all([
    readGitSync(workDir),
    load(
      workDir,
      {
        HOME: home,
        XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
        AGENTREE_STATUSLINE_CONFIG_DIR: process.env.AGENTREE_STATUSLINE_CONFIG_DIR,
      },
      nodeFs,
      defaults,
    ),
  ]);
  const mergedOptions = optionsOf(foundCfg.options);

  const childTexts = discoverChildTranscripts(mainText, home);
  const usageFallback = cli !== null && parsedMeta.rawQuota === null
    ? fetchAgyUsageFallback()
    : null;
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || null;

  const resourceGate = readResourceGateSnapshot(process.env);
  const agentRuns = readAgentRunSnapshots(process.env);
  const rendered = renderAntigravityBand({
    rawPayload: effectiveRawPayload,
    mainTranscriptText: mainText,
    childTranscriptTexts: childTexts,
    usageFallbackJson: usageFallback,
    git,
    nowEpoch: Date.now() / 1000,
    tz,
    homeDir: home,
    env: process.env,
    options: {
      ...mergedOptions,
      rightEdge: 2,
    },
    colsOverride: cli?.cols,
    plain: cli?.plain ?? false,
    resourceGate,
    agentRuns,
  });

  if (rendered) {
    process.stdout.write(rendered + "\n");
  }
}

void main();
