// Pure Antigravity status document builder and multi-row band renderer.
//
// Strings together antigravity_records.ts, claude.ts (statusFigures), and
// band.ts (bandLines + accountLine) so the same fixed-column grid draws on
// Antigravity CLI as on Claude Code.

import { settings, stripAnsi } from "./formatting.ts";
import type { Env } from "./formatting.ts";
import { join } from "./spans.ts";
import type { Span } from "./spans.ts";
import { stripEnd } from "./exact.ts";
import type { Dict } from "./py.ts";
import { seedLimitsSnapshot } from "./claude_calib.ts";
import type { Calib } from "./claude_calib.ts";
import { ctxWindowFor, statusFigures } from "./claude.ts";
import {
  ROW_NAMES, accountLine, bandLines, drawnIn, rootDrawn,
} from "./band.ts";
import { resourceGateLine } from "./resource_gate.ts";
import type { ResourceGateSnapshot } from "./resource_gate.ts";
import { agentRunsLines } from "./agent_runs.ts";
import type { AgentRunSnapshot } from "./agent_runs.ts";
import type { Phase } from "./band.ts";
import type { TreeAgents } from "./band_tree.ts";
import type { Live, Options, Place } from "./options_spec.ts";
import {
  buildAntigravityTreeTask, foldAntigravitySubagent,
  foldAntigravityTranscript, parseJsonlRecords, readAntigravityPayload,
  readAntigravityQuota,
} from "./antigravity_records.ts";
import type { Git } from "./transcript_math.ts";

type AntigravityRenderInputs = {
  readonly rawPayload: string;
  readonly mainTranscriptText: string | null;
  readonly childTranscriptTexts: Readonly<Record<string, string>>;
  readonly usageFallbackJson?: unknown;
  readonly git: Git;
  readonly nowEpoch: number;
  readonly tz: string | null;
  readonly homeDir: string;
  readonly env: Env;
  readonly options: Pick<
    Options,
    "hide" | "markSpacing" | "subscriptDecimals" | "rightEdge" | "rows" | "finishedWithin"
  >;
  readonly colsOverride?: number;
  readonly rate?: number | null;
  readonly calib?: Calib | null;
  readonly plain?: boolean;
  readonly resourceGate?: ResourceGateSnapshot | null;
  readonly agentRuns?: readonly AgentRunSnapshot[];
};

/** Build the complete FiguresDoc (including `agents: TreeAgents`) for Antigravity. */
function buildAntigravityStatusDoc(inp: AntigravityRenderInputs): {
  readonly doc: Dict;
  readonly phase: Phase;
  readonly cols: number;
} {
  const meta = readAntigravityPayload(inp.rawPayload);
  const isWorking = meta.agentState === "working";
  const phase: Phase = isWorking ? "running" : "done";
  const mainRecords = inp.mainTranscriptText === null
    ? null
    : parseJsonlRecords(inp.mainTranscriptText);

  const initialPass = foldAntigravityTranscript(
    mainRecords,
    new Map(),
    meta.payload.model || meta.payload.model_id,
    isWorking,
    inp.nowEpoch,
  );

  const childFolds = new Map(
    initialPass.subagents.flatMap((sub) => {
      const text = inp.childTranscriptTexts[sub.id];
      if (text === undefined) return [];
      const childRecs = parseJsonlRecords(text);
      return [[
        sub.id,
        foldAntigravitySubagent(sub.id, childRecs, sub.model || meta.payload.model),
      ] as const];
    }),
  );

  const folded = childFolds.size > 0
    ? foldAntigravityTranscript(
      mainRecords,
      childFolds,
      meta.payload.model || meta.payload.model_id,
      isWorking,
      inp.nowEpoch,
    )
    : initialPass;

  const quotaSource = meta.rawQuota ?? inp.usageFallbackJson ?? null;
  const prepared = readAntigravityQuota(
    quotaSource,
    meta.payload.model + " " + meta.payload.model_id,
    inp.nowEpoch,
  );
  const snap = seedLimitsSnapshot(prepared.limits, prepared.reading);
  const calib = inp.calib ?? null;
  const winSize = ctxWindowFor(
    meta.payload.ctx_window,
    meta.payload.model + meta.payload.model_id,
  );

  const baseDoc = statusFigures({
    payload: meta.payload,
    transcript: folded.transcript,
    turns: mainRecords === null ? null : folded.turns,
    git: inp.git,
    prepared,
    snap,
    calib,
    now: inp.nowEpoch,
    tz: inp.tz,
    rate: inp.rate ?? null,
  });

  const treeTasks = folded.subagents.map((spec) =>
    buildAntigravityTreeTask(
      spec,
      childFolds.get(spec.id) ?? null,
      inp.nowEpoch,
      winSize,
      calib,
      snap,
    ));

  const treeAgents: TreeAgents = {
    tasks: treeTasks,
    limits: prepared.limits,
    now: inp.nowEpoch,
    turnStart: isWorking && folded.transcript.turn_s > 0
      ? folded.transcript.turn_s
      : null,
    mainBackground: folded.bgOpen,
    ...(folded.bgEnded.length > 0 ? { mainEnded: folded.bgEnded } : {}),
    linger: inp.options.finishedWithin,
    home: inp.homeDir,
    cwd: meta.payload.current_dir,
  };

  const cols = inp.colsOverride && inp.colsOverride > 0
    ? inp.colsOverride
    : meta.terminalWidth;

  return {
    doc: { ...baseDoc, agents: treeAgents as unknown as Dict },
    phase,
    cols,
  };
}

/** Render the multi-row status band and account line for Antigravity CLI. */
export function renderAntigravityBand(inp: AntigravityRenderInputs): string {
  const { doc, phase, cols } = buildAntigravityStatusDoc(inp);
  const rightEdge = inp.options.rightEdge ?? 2;
  const st = settings(
    inp.env,
    inp.options.markSpacing,
    inp.options.subscriptDecimals,
    rightEdge,
  );
  const rowsCfg = inp.options.rows;
  const hide = inp.options.hide;
  const live = Object.fromEntries(
    ROW_NAMES.map((r) => [r, rowsCfg[r].live as Live]),
  );
  const places = Object.fromEntries(
    ROW_NAMES.map((r) => [r, rowsCfg[r].place as Place]),
  );
  const agentsLive = rowsCfg.subagents.live as Live;
  const rooted = rootDrawn(
    rowsCfg.session.place as Place,
    rowsCfg.session.live as Live,
    phase,
    hide,
  );

  const accountFor = (place: Place): readonly Span[][] => {
    if (
      rowsCfg.account.place !== place ||
      !drawnIn(rowsCfg.account.live as Live, phase)
    ) {
      return [];
    }
    const row = accountLine(st, doc, hide, cols, inp.homeDir, 0, rooted);
    return row.length > 0 ? [row] : [];
  };

  const bandFor = (place: Place): readonly Span[][] =>
    bandLines(st, doc, cols, hide, {
      rate: inp.rate ?? null,
      phase,
      live,
      place,
      places,
      agents: agentsLive,
      linger: inp.options.finishedWithin,
    });

  const gateFor = (place: Place): readonly Span[][] => {
    if (rowsCfg.account.place !== place || !inp.resourceGate) return [];
    const row = resourceGateLine(
      st,
      inp.resourceGate.status,
      inp.nowEpoch * 1000,
      inp.resourceGate.pidAlive,
      hide,
      cols,
      0,
    );
    return row.length > 0 ? [row] : [];
  };

  const runsFor = (place: Place): readonly Span[][] => {
    if (rowsCfg.account.place !== place || !inp.agentRuns?.length) return [];
    return agentRunsLines(
      st,
      inp.agentRuns,
      inp.nowEpoch * 1000,
      hide,
      cols,
      0,
    );
  };

  const allLines: readonly Span[][] = [
    ...accountFor("above"),
    ...gateFor("above"),
    ...runsFor("above"),
    ...bandFor("above"),
    ...accountFor("footer"),
    ...gateFor("footer"),
    ...runsFor("footer"),
    ...bandFor("footer"),
  ];

  const text = allLines
    .map((line) => stripEnd(join(line, false, false, st.truecolor)))
    .filter((line) => line.length > 0)
    .join("\n");

  return inp.plain ? stripAnsi(text) : text;
}
