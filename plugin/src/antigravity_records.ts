// Antigravity CLI statusLine payload, quota, and transcript.jsonl parser.
//
// Pure functional core: takes decoded JSON / UTF-8 strings and returns
// Transcript, Turn[], Limits, BgTask[], and TreeTask[] values for figures.ts
// and band.ts, with no file, process, clock, or environment reads.

import { isDict, pyDig, pyGet, pyOr } from "./py.ts";
import type { Dict } from "./py.ts";
import { firstMax, firstMin, printableText, stripSpace } from "./exact.ts";
import { NO_LIMITS, pct, reset } from "./claude_sources.ts";
import type { Limits, PreparedClaudeReading } from "./claude_sources.ts";
import type { Calib, Snapshot } from "./claude_calib.ts";
import { agentShares } from "./subagent_tasks.ts";
import type { TreeTask } from "./subagent_tasks.ts";
import {
  EMPTY_TRANSCRIPT, MODEL_PRICE, W_CACHE_READ, W_CACHE_WRITE, _stampUtc,
  etaFinish, parseEtaSeconds, squash, threadClock, transcript, tsEpoch, turn,
  turnClock, usdForTokens,
} from "./transcript_math.ts";
import type {
  AgentEta, BgTask, Payload, Prices, Rec, Span, Transcript, Turn,
} from "./transcript_math.ts";

// Prices in USD per token: [fresh_in, out, cache_read, cache_write].
const ANTIGRAVITY_MODEL_PRICE: readonly (readonly [string, Prices])[] = [
  ["neon", [2.5e-6, 15e-6, 0.25e-6, 2.5e-6]],
  ["orchestrator", [2.5e-6, 15e-6, 0.25e-6, 2.5e-6]],
  ["carbon", [1.25e-6, 10e-6, 0.125e-6, 1.25e-6]],
  ["hydrogen", [0.3e-6, 2.5e-6, 0.03e-6, 0.3e-6]],
  ["flash", [0.3e-6, 2.5e-6, 0.03e-6, 0.3e-6]],
  ...MODEL_PRICE,
  ["gemini", [1.25e-6, 10e-6, 0.125e-6, 1.25e-6]],
];

const WAITING_TOOL_NAMES: ReadonlySet<string> = new Set([
  "ask_question",
  "invoke_subagent",
]);

const EFFORT_SUFFIX = /[-_ (\[]*(low|medium|high|xhigh|max)[\])]*$/i;

type AntigravityStatusMeta = {
  readonly payload: Payload;
  readonly agentState: string;
  readonly conversationId: string;
  readonly terminalWidth: number;
  readonly rawQuota: unknown;
};

type SpawnedSubagent = {
  readonly id: string;
  readonly logPath: string;
  readonly role: string;
  readonly agentType: string;
  readonly prompt: string;
  readonly model: string;
  readonly spawnedAt: number | null;
  readonly repliedAt: number | null;
};

type AntigravityChildFold = {
  readonly id: string;
  readonly model: string;
  readonly effort: string;
  readonly fresh: number;
  readonly cacheRead: number;
  readonly out: number;
  readonly ctx: number;
  readonly calls: number;
  readonly usdParts: readonly (readonly [number | null, number])[];
  readonly usdIn: number;
  readonly usdOut: number;
  readonly usdCr: number;
  readonly linesAdded: number;
  readonly linesRemoved: number;
  readonly eta: readonly number[];
  readonly work: readonly Span[];
  readonly tools: readonly Span[];
  readonly waiting: readonly Span[];
  readonly pending: readonly (readonly [number, string])[];
  readonly openAt: number | null;
  readonly firstEpoch: number | null;
  readonly lastSeen: number | null;
  readonly progress: string;
  readonly hasFinalReply: boolean;
  readonly bgOpen: readonly BgTask[];
  readonly bgEnded: readonly BgTask[];
};

type AntigravityFoldResult = {
  readonly transcript: Transcript;
  readonly turns: readonly Turn[];
  readonly subagents: readonly SpawnedSubagent[];
  readonly bgOpen: readonly BgTask[];
  readonly bgEnded: readonly BgTask[];
};

function strVal(v: unknown): string {
  return typeof v === "string" ? v : typeof v === "number" ? String(v) : "";
}

function numVal(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

function sumNums(xs: readonly number[]): number {
  return xs.reduce((a, b) => a + b, 0);
}

/** Decode a JSON-stringified tool argument value (`"\"research\""` -> `"research"`). */
export function decodeToolArg(raw: unknown): unknown {
  if (typeof raw !== "string") return raw;
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith("\"") && trimmed.endsWith("\"")) ||
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return raw;
    }
  }
  return raw;
}

/** Infer reasoning effort from explicit field or model suffix (`-medium`, `(Low)`). */
export function inferEffort(explicitEffort: string, modelText: string): string {
  const clean = explicitEffort.trim().toLowerCase();
  if (clean) return clean;
  const m = EFFORT_SUFFIX.exec(modelText.trim());
  return m ? m[1].toLowerCase() : "";
}

/** Map Antigravity subagent TypeName onto agentree-statusline's canonical kind. */
function mapSubagentKind(typeName: string): string {
  const low = typeName.trim().toLowerCase();
  if (low === "research") return "Explore";
  if (low === "self") return "general-purpose";
  if (low === "plan") return "Plan";
  return typeName || "local_agent";
}

/** Candidate transcript.jsonl paths, normalizing `.gemini/antigravity/brain`
 * to `.gemini/antigravity-cli/brain` (claim antigravity-cli/statusline/stdin-and-multiline-stdout). */
export function antigravityTranscriptCandidates(
  rawTranscriptPath: string,
  conversationId: string,
  homeDir: string,
): readonly string[] {
  const validRaw = rawTranscriptPath &&
      !rawTranscriptPath.endsWith("/brain/.system_generated/logs/transcript.jsonl")
    ? [
      rawTranscriptPath,
      rawTranscriptPath.replace(
        "/.gemini/antigravity/brain/",
        "/.gemini/antigravity-cli/brain/",
      ),
    ]
    : [];
  const byId = conversationId && homeDir
    ? [
      `${homeDir}/.gemini/antigravity-cli/brain/${conversationId}/.system_generated/logs/transcript.jsonl`,
      `${homeDir}/.gemini/antigravity/brain/${conversationId}/.system_generated/logs/transcript.jsonl`,
    ]
    : [];
  return [...new Set([...validRaw, ...byId])];
}

function isoResetEpoch(iso: unknown): number | null {
  if (typeof iso !== "string" || !iso || iso.startsWith("1970-01-01")) {
    return null;
  }
  return tsEpoch(iso);
}

type QuotaWindowPair = {
  readonly fiveUsedPct: number | null;
  readonly fiveResetEpoch: number | null;
  readonly weekUsedPct: number | null;
  readonly weekResetEpoch: number | null;
};

function extractQuotaFromMap(quota: Dict, isThirdParty: boolean): QuotaWindowPair {
  const prefix = isThirdParty ? "3p" : "gemini";
  const five = pyGet(quota, `${prefix}-5h`);
  const week = pyGet(quota, `${prefix}-weekly`);
  const used = (entry: unknown): number | null => {
    if (!isDict(entry)) return null;
    const rem = pyGet(entry, "remaining_fraction");
    return typeof rem === "number" && Number.isFinite(rem)
      ? Math.max(0, Math.min(100, (1 - rem) * 100))
      : null;
  };
  const rst = (entry: unknown): number | null =>
    isDict(entry) ? isoResetEpoch(pyGet(entry, "reset_time")) : null;
  return {
    fiveUsedPct: used(five),
    fiveResetEpoch: rst(five),
    weekUsedPct: used(week),
    weekResetEpoch: rst(week),
  };
}

function extractQuotaFromUsageCmd(raw: Dict, isThirdParty: boolean): QuotaWindowPair {
  const groups = pyDig(raw, "command", "data", "groups");
  if (!Array.isArray(groups)) {
    return {
      fiveUsedPct: null,
      fiveResetEpoch: null,
      weekUsedPct: null,
      weekResetEpoch: null,
    };
  }
  const wantIdPrefix = isThirdParty ? "3p-" : "gemini-";
  const buckets = groups.flatMap((g) => {
    const b = isDict(g) ? pyGet(g, "buckets") : null;
    return Array.isArray(b) ? b : [];
  });
  const byId = (id: string): Dict | null =>
    (buckets.find((b) => isDict(b) && pyGet(b, "id") === id) as Dict | undefined) ??
      null;
  const five = byId(`${wantIdPrefix}5h`);
  const week = byId(`${wantIdPrefix}weekly`);
  const used = (b: Dict | null): number | null => {
    const rem = b ? pyGet(b, "remaining_fraction") : null;
    return typeof rem === "number" && Number.isFinite(rem)
      ? Math.max(0, Math.min(100, (1 - rem) * 100))
      : null;
  };
  return {
    fiveUsedPct: used(five),
    fiveResetEpoch: five ? isoResetEpoch(pyGet(five, "reset_time")) : null,
    weekUsedPct: used(week),
    weekResetEpoch: week ? isoResetEpoch(pyGet(week, "reset_time")) : null,
  };
}

/** Project Antigravity statusLine `quota` or `agy usage --json` into PreparedClaudeReading. */
export function readAntigravityQuota(
  rawQuotaOrUsage: unknown,
  modelName: string,
  nowEpoch: number,
): PreparedClaudeReading {
  if (!isDict(rawQuotaOrUsage)) {
    return { reading: {}, limits: NO_LIMITS };
  }
  const lowModel = modelName.toLowerCase();
  const isThirdParty = lowModel.includes("claude") || lowModel.includes("opus") ||
    lowModel.includes("sonnet") || lowModel.includes("gpt");
  const pair = Object.hasOwn(rawQuotaOrUsage, "command")
    ? extractQuotaFromUsageCmd(rawQuotaOrUsage, isThirdParty)
    : extractQuotaFromMap(rawQuotaOrUsage, isThirdParty);
  if (pair.fiveUsedPct === null && pair.weekUsedPct === null) {
    return { reading: {}, limits: NO_LIMITS };
  }
  const limits: Limits = {
    ...NO_LIMITS,
    session_pct: pair.fiveUsedPct === null ? "" : pct(pair.fiveUsedPct),
    session_reset: pair.fiveResetEpoch === null ? "" : reset(pair.fiveResetEpoch),
    weekly_pct: pair.weekUsedPct === null ? "" : pct(pair.weekUsedPct),
    weekly_reset: pair.weekResetEpoch === null ? "" : reset(pair.weekResetEpoch),
  };
  const windows = [
    ...(pair.fiveUsedPct !== null
      ? [{
        id: "five_hour",
        duration_seconds: 18000,
        used_percent: pair.fiveUsedPct,
        ...(pair.fiveResetEpoch !== null
          ? { resets_at: _stampUtc(pair.fiveResetEpoch) }
          : {}),
      }]
      : []),
    ...(pair.weekUsedPct !== null
      ? [{
        id: "seven_day",
        duration_seconds: 604800,
        used_percent: pair.weekUsedPct,
        ...(pair.weekResetEpoch !== null
          ? { resets_at: _stampUtc(pair.weekResetEpoch) }
          : {}),
      }]
      : []),
  ];
  return {
    reading: {
      schema_version: 1,
      as_of: _stampUtc(nowEpoch),
      buckets: [{ id: "default", windows }],
    },
    limits,
  };
}

/** Parse Antigravity CLI's statusLine stdin JSON payload. */
export function readAntigravityPayload(raw: string): AntigravityStatusMeta {
  const parsed: unknown = raw.trim() ? JSON.parse(raw) : {};
  const d: Dict = isDict(parsed) ? parsed : {};
  const modelObj = isDict(d.model) ? d.model : {};
  const wsObj = isDict(d.workspace) ? d.workspace : {};
  const ctxObj = isDict(d.context_window) ? d.context_window : {};
  const modelId = strVal(modelObj.id);
  const display = strVal(modelObj.display_name) || modelId;
  const effort = inferEffort(strVal(modelObj.effort), display || modelId);
  const convId = strVal(d.conversation_id) || strVal(d.session_id);
  const cwd = strVal(wsObj.current_dir) || strVal(d.cwd);
  const proj = strVal(wsObj.project_dir) || cwd;
  const quotaPair = isDict(d.quota)
    ? extractQuotaFromMap(d.quota, (display + modelId).toLowerCase().includes("claude"))
    : null;
  const widthRaw = numVal(d.terminal_width);
  return {
    agentState: strVal(d.agent_state),
    conversationId: convId,
    terminalWidth: widthRaw > 0 ? Math.trunc(widthRaw) : 120,
    rawQuota: d.quota ?? null,
    payload: {
      current_dir: cwd,
      project_dir: proj,
      model: display,
      model_id: modelId,
      ctx_window: numVal(ctxObj.context_window_size) > 0
        ? String(Math.trunc(numVal(ctxObj.context_window_size)))
        : "1048576",
      transcript: strVal(d.transcript_path),
      cost_usd: "",
      lines_added: "",
      lines_removed: "",
      output_style: "",
      effort,
      session_id: convId,
      rl_session_pct: quotaPair?.fiveUsedPct != null ? pct(quotaPair.fiveUsedPct) : "",
      rl_session_reset: quotaPair?.fiveResetEpoch != null ? String(quotaPair.fiveResetEpoch) : "",
      rl_weekly_pct: quotaPair?.weekUsedPct != null ? pct(quotaPair.weekUsedPct) : "",
      rl_weekly_reset: quotaPair?.weekResetEpoch != null ? String(quotaPair.weekResetEpoch) : "",
      pr_number: "",
    },
  };
}

/** Parse JSONL text into plain objects, skipping incomplete or malformed lines. */
export function parseJsonlRecords(text: string): readonly Rec[] {
  return text.split("\n").flatMap((line) => {
    const trimmed = stripSpace(line);
    if (!trimmed) return [];
    try {
      const v: unknown = JSON.parse(trimmed);
      return isDict(v) ? [v] : [];
    } catch {
      return [];
    }
  });
}

function cleanUserPrompt(rawContent: string): string {
  const reqMatch = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i.exec(rawContent);
  const body = reqMatch ? reqMatch[1] : rawContent.replace(/<[A-Z_]+>[\s\S]*?<\/[A-Z_]+>/g, "");
  const first = body.split("\n").map((l) => l.trim()).find((l) => l.length > 0) ?? "";
  return squash(first);
}

function cleanAssistantLine(rawContent: string): string {
  const withoutEta = printableText(rawContent).replace(
    /(?<![^\n]).*?skills\/coding-agent-usage-line-report-eta: ETA [^\n]*/gu,
    "",
  );
  const first = withoutEta.split("\n").map((l) => l.trim()).find((l) => l.length > 0) ?? "";
  return squash(first);
}

const DIFF_COUNTS_RE = /\(\+(\d+)\/-(\d+) lines\)/g;
const CREATED_AT_RE = /Created At:\s*(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})/;
const COMPLETED_AT_RE = /Completed At:\s*(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})/;
const SUBAGENT_CREATED_RE =
  /Created the following subagent:\s*\{\s*"conversationId":\s*"([^"]+)"(?:,\s*"logAbsoluteUri":\s*"file:\/\/([^"]+)")?/;
const BG_TASK_RE = /Tool is running as a background task with task id:\s*(\S+)/;
const BG_DONE_RE = /sender=(\S+)\s+priority=\S+\s+content=Task id "([^"]+)" finished/;
const SENDER_MSG_RE = /\[Message\][^\n]*?\bsender=([0-9a-f-]{36})\b/;

function parseLocalOrUtcStamp(isoPrefix: string, fullLine: string): number | null {
  const fullMatch = new RegExp(`${isoPrefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[.\\d]*(Z|[+-]\\d{2}:\\d{2})`).exec(fullLine);
  if (fullMatch) {
    const ms = Date.parse(fullMatch[0]);
    return Number.isFinite(ms) ? ms / 1000 : null;
  }
  return tsEpoch(isoPrefix + "Z");
}

function parseDiffCounts(content: string): readonly [number, number] {
  const matches = [...content.matchAll(DIFF_COUNTS_RE)];
  return matches.reduce<readonly [number, number]>(
    ([a, r], m) => [a + Number(m[1]), r + Number(m[2])],
    [0, 0],
  );
}

type PendingCall = {
  readonly name: string;
  readonly startedAt: number;
  readonly args: Dict;
};

/** Fold a child subagent's `transcript.jsonl` records. */
export function foldAntigravitySubagent(
  id: string,
  records: readonly Rec[],
  fallbackModel: string,
): AntigravityChildFold {
  type State = {
    readonly model: string;
    readonly effort: string;
    readonly fresh: number;
    readonly cacheRead: number;
    readonly out: number;
    readonly ctx: number;
    readonly calls: number;
    readonly usdParts: readonly (readonly [number | null, number])[];
    readonly usdIn: number;
    readonly usdOut: number;
    readonly usdCr: number;
    readonly linesAdded: number;
    readonly linesRemoved: number;
    readonly eta: readonly number[];
    readonly work: readonly Span[];
    readonly tools: readonly Span[];
    readonly waiting: readonly Span[];
    readonly pendingQueue: readonly PendingCall[];
    readonly openAt: number | null;
    readonly firstEpoch: number | null;
    readonly lastSeen: number | null;
    readonly progress: string;
    readonly hasFinalReply: boolean;
    readonly bgOpen: ReadonlyMap<string, BgTask>;
    readonly bgEnded: readonly BgTask[];
  };

  const init: State = {
    model: fallbackModel,
    effort: inferEffort("", fallbackModel),
    fresh: 0,
    cacheRead: 0,
    out: 0,
    ctx: 0,
    calls: 0,
    usdParts: [],
    usdIn: 0,
    usdOut: 0,
    usdCr: 0,
    linesAdded: 0,
    linesRemoved: 0,
    eta: [],
    work: [],
    tools: [],
    waiting: [],
    pendingQueue: [],
    openAt: null,
    firstEpoch: null,
    lastSeen: null,
    progress: "",
    hasFinalReply: false,
    bgOpen: new Map(),
    bgEnded: [],
  };

  const fin = records.reduce<State>((st, rec) => {
    const rType = strVal(rec.type);
    const epoch = tsEpoch(rec.created_at);
    const firstEpoch = st.firstEpoch ?? epoch;
    const lastSeen = epoch ?? st.lastSeen;
    const content = strVal(rec.content);

    if (rType === "SYSTEM_MESSAGE" || rType === "USER_INPUT") {
      const doneMatch = BG_DONE_RE.exec(content);
      const closedId = doneMatch ? doneMatch[2] : "";
      const existingBg = closedId ? st.bgOpen.get(closedId) : undefined;
      const nextBgOpen = new Map(st.bgOpen);
      if (closedId) nextBgOpen.delete(closedId);
      return {
        ...st,
        firstEpoch,
        lastSeen,
        openAt: st.openAt ?? epoch,
        hasFinalReply: false,
        bgOpen: nextBgOpen,
        bgEnded: existingBg && epoch !== null
          ? [...st.bgEnded, { ...existingBg, end: epoch }]
          : st.bgEnded,
      };
    }

    if (rType === "PLANNER_RESPONSE") {
      const mName = strVal(rec.model) || st.model;
      const eff = inferEffort("", mName) || st.effort;
      const f = numVal(rec.input_tokens);
      const cr = numVal(rec.cache_read_tokens);
      const o = numVal(rec.output_tokens);
      const billed = f > 0 || cr > 0 || o > 0;
      const [uIn, uOut, uCr] = billed
        ? usdForTokens(mName, f, 0, cr, o, ANTIGRAVITY_MODEL_PRICE)
        : [0, 0, 0];
      const callUsd = uIn + uOut + uCr;
      const rawCalls = Array.isArray(rec.tool_calls) ? rec.tool_calls : [];
      const parsedCalls: readonly PendingCall[] = epoch === null
        ? []
        : rawCalls.flatMap((tc) => {
          if (!isDict(tc)) return [];
          const rawArgs = isDict(tc.args) ? tc.args : {};
          const decodedArgs: Dict = Object.fromEntries(
            Object.entries(rawArgs).map(([k, v]) => [k, decodeToolArg(v)]),
          );
          return [{ name: strVal(tc.name), startedAt: epoch, args: decodedArgs }];
        });
      const etaSecs = parseEtaSeconds(content);
      const nextEta = etaSecs !== null && epoch !== null ? [epoch, etaSecs] : st.eta;
      const progLine = cleanAssistantLine(content);
      const closedWork: readonly Span[] =
        st.openAt !== null && epoch !== null && epoch > st.openAt
          ? [...st.work, [st.openAt, epoch]]
          : st.work;
      return {
        ...st,
        firstEpoch,
        lastSeen,
        model: mName,
        effort: eff,
        fresh: st.fresh + f,
        cacheRead: st.cacheRead + cr,
        out: st.out + o,
        ctx: f + cr > 0 ? f + cr : st.ctx,
        calls: st.calls + (billed ? 1 : 0),
        usdParts: billed ? [...st.usdParts, [epoch, callUsd]] : st.usdParts,
        usdIn: st.usdIn + uIn,
        usdOut: st.usdOut + uOut,
        usdCr: st.usdCr + uCr,
        eta: nextEta,
        work: closedWork,
        pendingQueue: [...st.pendingQueue, ...parsedCalls],
        openAt: parsedCalls.length > 0 ? epoch : null,
        progress: progLine || st.progress,
        hasFinalReply: parsedCalls.length === 0,
      };
    }

    if (rType === "GENERIC") {
      const [add, rem] = parseDiffCounts(content);
      const head = st.pendingQueue[0];
      const rest = st.pendingQueue.slice(1);
      const cMatch = CREATED_AT_RE.exec(content);
      const eMatch = COMPLETED_AT_RE.exec(content);
      const startT = (cMatch ? parseLocalOrUtcStamp(cMatch[1], content) : null) ??
        head?.startedAt ?? epoch;
      const endT = (eMatch ? parseLocalOrUtcStamp(eMatch[1], content) : null) ?? epoch;
      const validSpan = startT !== null && endT !== null && endT > startT;
      const spanItem: readonly Span[] = validSpan ? [[startT, endT]] : [];
      const isWait = head !== undefined && WAITING_TOOL_NAMES.has(head.name);
      const bgMatch = BG_TASK_RE.exec(content);
      const nextBg = new Map(st.bgOpen);
      if (bgMatch) {
        const taskId = bgMatch[1];
        const cmd = strVal(head?.args.CommandLine);
        const summary = strVal(head?.args.toolSummary) || cmd;
        nextBg.set(taskId, {
          id: taskId,
          kind: "bash",
          label: summary.slice(0, 120),
          start: startT,
          command: cmd.slice(0, 300),
        });
      }
      return {
        ...st,
        firstEpoch,
        lastSeen: endT ?? lastSeen,
        linesAdded: st.linesAdded + add,
        linesRemoved: st.linesRemoved + rem,
        tools: [...st.tools, ...spanItem],
        waiting: isWait ? [...st.waiting, ...spanItem] : st.waiting,
        pendingQueue: rest,
        openAt: endT ?? st.openAt,
        bgOpen: nextBg,
      };
    }

    return { ...st, firstEpoch, lastSeen };
  }, init);

  return {
    id,
    model: fin.model,
    effort: fin.effort,
    fresh: fin.fresh,
    cacheRead: fin.cacheRead,
    out: fin.out,
    ctx: fin.ctx,
    calls: fin.calls,
    usdParts: fin.usdParts,
    usdIn: fin.usdIn,
    usdOut: fin.usdOut,
    usdCr: fin.usdCr,
    linesAdded: fin.linesAdded,
    linesRemoved: fin.linesRemoved,
    eta: fin.eta,
    work: fin.work,
    tools: fin.tools,
    waiting: fin.waiting,
    pending: fin.pendingQueue.map((p) => [p.startedAt, p.name] as const),
    openAt: fin.openAt,
    firstEpoch: fin.firstEpoch,
    lastSeen: fin.lastSeen,
    progress: fin.progress,
    hasFinalReply: fin.hasFinalReply,
    bgOpen: [...fin.bgOpen.values()],
    bgEnded: fin.bgEnded,
  };
}

/** Build a TreeTask for band_tree.ts from a SpawnedSubagent and its folded transcript. */
export function buildAntigravityTreeTask(
  spec: SpawnedSubagent,
  fold: AntigravityChildFold | null,
  nowEpoch: number,
  windowSize: number,
  calib: Calib | null,
  snap: Snapshot | null,
): TreeTask {
  const isDone = spec.repliedAt !== null ||
    (fold !== null && fold.hasFinalReply && fold.bgOpen.length === 0 &&
      fold.pending.length === 0);
  const isWaiting = !isDone && fold !== null && fold.hasFinalReply &&
    fold.bgOpen.length > 0;
  const status = isDone ? "completed" : isWaiting ? "waiting" : "running";
  const startSec = fold?.firstEpoch ?? spec.spawnedAt;
  const liveWork: readonly Span[] = fold === null
    ? []
    : status === "running" && fold.openAt !== null && nowEpoch > fold.openAt
    ? [...fold.work, [fold.openAt, nowEpoch]]
    : fold.work;
  const liveTools: readonly Span[] = fold === null
    ? []
    : status === "running"
    ? [
      ...fold.tools,
      ...fold.pending
        .filter(([t]) => nowEpoch > t)
        .map(([t]) => [t, nowEpoch] as const),
    ]
    : fold.tools;
  const liveWaiting: readonly Span[] = fold === null
    ? []
    : status === "running"
    ? [
      ...fold.waiting,
      ...fold.pending
        .filter(([t, n]) => nowEpoch > t && WAITING_TOOL_NAMES.has(n))
        .map(([t]) => [t, nowEpoch] as const),
    ]
    : fold.waiting;
  const [busyS, toolS, waitS] = threadClock(liveWork, liveTools, liveWaiting);
  const modelS = firstMax([0, busyS - toolS - waitS]);
  const inAll = fold ? fold.fresh + fold.cacheRead : 0;
  const tokUp = fold && fold.calls > 0
    ? Math.trunc(fold.fresh + W_CACHE_READ * fold.cacheRead)
    : null;
  const totalCost = fold ? sumNums(fold.usdParts.map(([, c]) => c)) : 0;
  const etaVal = fold === null
    ? null
    : fold.eta.length === 2 && fold.eta[1] === 0
    ? []
    : fold.eta;

  const usage: Dict = {
    tok_up: tokUp,
    tok_down: fold ? fold.out : 0,
    cache_pct: inAll > 0 && fold ? Math.trunc((100 * fold.cacheRead) / inAll) : -1,
    ctx_tokens: fold ? fold.ctx : 0,
    cost: totalCost,
    parts: fold ? fold.usdParts : [],
    model: fold?.model || spec.model,
    effort: fold?.effort || inferEffort("", spec.model),
    calls: fold ? fold.calls : 0,
    last_epoch: fold?.lastSeen ?? null,
    lines_added: fold ? fold.linesAdded : 0,
    lines_removed: fold ? fold.linesRemoved : 0,
    tool_s: toolS,
    eta: etaVal,
    work: liveWork,
    open_at: status === "running" ? fold?.openAt ?? null : null,
    tools: liveTools,
    model_s: fold ? modelS : null,
    waiting: liveWaiting,
    pending: fold ? fold.pending : [],
    background: fold ? fold.bgOpen.map((b) => [b.id, b.kind] as const) : [],
    compactions: 0,
    last_seen: fold?.lastSeen ?? null,
    api_error: false,
    cwd: "",
    blocks: fold ? fold.calls : 0,
    inbox: 0,
    ctx_window: windowSize,
    branch: "",
  };

  const task: Dict = {
    id: spec.id,
    name: spec.role || spec.id.slice(0, 8),
    type: "local_agent",
    status,
    description: squash(spec.prompt.split("\n")[0] ?? ""),
    label: "",
    startTime: startSec === null ? null : startSec * 1000,
    model: String(usage.model),
    effort: String(usage.effort),
    tokenSamples: [],
  };

  const meta: Dict = {
    agentType: mapSubagentKind(spec.agentType),
  };

  return {
    task,
    usage,
    meta,
    shares: agentShares(usage, calib, snap),
    progress: fold?.progress ?? "",
    bgTasks: fold?.bgOpen ?? [],
    ...(fold && fold.bgEnded.length > 0 ? { bgEnded: fold.bgEnded } : {}),
  };
}

/** Fold main `transcript.jsonl` records and optional child folds into Transcript + Turn[]. */
export function foldAntigravityTranscript(
  records: readonly Rec[] | null,
  childFolds: ReadonlyMap<string, AntigravityChildFold>,
  fallbackModel: string,
  isWorking: boolean,
  nowEpoch: number,
): AntigravityFoldResult {
  if (records === null) {
    return {
      transcript: EMPTY_TRANSCRIPT,
      turns: [],
      subagents: [],
      bgOpen: [],
      bgEnded: [],
    };
  }
  if (records.length === 0) {
    return {
      transcript: transcript({
        tok_up: 0,
        tok_down: 0,
        cache_pct: -1,
        ctx_tokens: 0,
        user_ts: "",
        user_text: "",
        asst_ts: "",
        asst_text: "",
        busy_s: 0,
        start_s: 0,
      }),
      turns: [],
      subagents: [],
      bgOpen: [],
      bgEnded: [],
    };
  }

  type TurnAcc = {
    readonly index: number;
    readonly ts: string;
    readonly startEpoch: number | null;
    readonly endEpoch: number | null;
    readonly text: string;
    readonly fresh: number;
    readonly cacheRead: number;
    readonly out: number;
    readonly ctx: number;
    readonly prevCtx: number;
    readonly calls: number;
    readonly usdIn: number;
    readonly usdOut: number;
    readonly usdCr: number;
    readonly parts: readonly (readonly [number | null, number])[];
    readonly tools: readonly Span[];
    readonly waiting: readonly Span[];
    readonly linesAdded: number;
    readonly linesRemoved: number;
    readonly eta: readonly number[];
    readonly childIds: readonly string[];
  };

  type MainAcc = {
    readonly turns: readonly TurnAcc[];
    readonly current: TurnAcc | null;
    readonly work: readonly Span[];
    readonly tools: readonly Span[];
    readonly waiting: readonly Span[];
    readonly pendingQueue: readonly PendingCall[];
    readonly openAt: number | null;
    readonly firstEpoch: number | null;
    readonly lastSeen: number | null;
    readonly userTs: string;
    readonly userText: string;
    readonly asstTs: string;
    readonly asstText: string;
    readonly lastCtx: number;
    readonly eta: readonly number[];
    readonly subagents: readonly SpawnedSubagent[];
    readonly bgOpen: ReadonlyMap<string, BgTask>;
    readonly bgEnded: readonly BgTask[];
  };

  const emptyMain: MainAcc = {
    turns: [],
    current: null,
    work: [],
    tools: [],
    waiting: [],
    pendingQueue: [],
    openAt: null,
    firstEpoch: null,
    lastSeen: null,
    userTs: "",
    userText: "",
    asstTs: "",
    asstText: "",
    lastCtx: 0,
    eta: [],
    subagents: [],
    bgOpen: new Map(),
    bgEnded: [],
  };

  const acc = records.reduce<MainAcc>((st, rec) => {
    const rType = strVal(rec.type);
    const tsStr = strVal(rec.created_at);
    const epoch = tsEpoch(tsStr);
    const firstEpoch = st.firstEpoch ?? epoch;
    const lastSeen = epoch ?? st.lastSeen;
    const content = strVal(rec.content);

    if (rType === "USER_INPUT") {
      const finishedTurns = st.current ? [...st.turns, st.current] : st.turns;
      const uText = cleanUserPrompt(content);
      const nextIdx = finishedTurns.length + 1;
      const nextTurn: TurnAcc = {
        index: nextIdx,
        ts: tsStr,
        startEpoch: epoch,
        endEpoch: epoch,
        text: uText,
        fresh: 0,
        cacheRead: 0,
        out: 0,
        ctx: st.lastCtx,
        prevCtx: st.lastCtx,
        calls: 0,
        usdIn: 0,
        usdOut: 0,
        usdCr: 0,
        parts: [],
        tools: [],
        waiting: [],
        linesAdded: 0,
        linesRemoved: 0,
        eta: [],
        childIds: [],
      };
      return {
        ...st,
        firstEpoch,
        lastSeen,
        turns: finishedTurns,
        current: nextTurn,
        openAt: epoch,
        userTs: tsStr || st.userTs,
        userText: uText || st.userText,
        eta: [],
      };
    }

    if (rType === "SYSTEM_MESSAGE") {
      const senderMatch = SENDER_MSG_RE.exec(content);
      const senderId = senderMatch ? senderMatch[1] : "";
      const updatedSubs = senderId && epoch !== null
        ? st.subagents.map((s) =>
          s.id === senderId ? { ...s, repliedAt: epoch } : s)
        : st.subagents;
      const doneMatch = BG_DONE_RE.exec(content);
      const closedId = doneMatch ? doneMatch[2] : "";
      const existingBg = closedId ? st.bgOpen.get(closedId) : undefined;
      const nextBgOpen = new Map(st.bgOpen);
      if (closedId) nextBgOpen.delete(closedId);
      return {
        ...st,
        firstEpoch,
        lastSeen,
        openAt: st.openAt ?? epoch,
        subagents: updatedSubs,
        bgOpen: nextBgOpen,
        bgEnded: existingBg && epoch !== null
          ? [...st.bgEnded, { ...existingBg, end: epoch }]
          : st.bgEnded,
      };
    }

    if (rType === "PLANNER_RESPONSE") {
      const mName = strVal(rec.model) || fallbackModel;
      const f = numVal(rec.input_tokens);
      const cr = numVal(rec.cache_read_tokens);
      const o = numVal(rec.output_tokens);
      const billed = f > 0 || cr > 0 || o > 0;
      const [uIn, uOut, uCr] = billed
        ? usdForTokens(mName, f, 0, cr, o, ANTIGRAVITY_MODEL_PRICE)
        : [0, 0, 0];
      const callUsd = uIn + uOut + uCr;
      const nextCtx = f + cr > 0 ? f + cr : st.lastCtx;
      const rawCalls = Array.isArray(rec.tool_calls) ? rec.tool_calls : [];
      const parsedCalls: readonly PendingCall[] = epoch === null
        ? []
        : rawCalls.flatMap((tc) => {
          if (!isDict(tc)) return [];
          const rawArgs = isDict(tc.args) ? tc.args : {};
          const decodedArgs: Dict = Object.fromEntries(
            Object.entries(rawArgs).map(([k, v]) => [k, decodeToolArg(v)]),
          );
          return [{ name: strVal(tc.name), startedAt: epoch, args: decodedArgs }];
        });
      const etaSecs = parseEtaSeconds(content);
      const nextEta = etaSecs !== null && epoch !== null ? [epoch, etaSecs] : st.eta;
      const cleanLine = cleanAssistantLine(content);
      const closedWork: readonly Span[] =
        st.openAt !== null && epoch !== null && epoch > st.openAt
          ? [...st.work, [st.openAt, epoch]]
          : st.work;
      const cur = st.current;
      const nextCur: TurnAcc | null = cur === null ? null : {
        ...cur,
        endEpoch: epoch ?? cur.endEpoch,
        fresh: cur.fresh + f,
        cacheRead: cur.cacheRead + cr,
        out: cur.out + o,
        ctx: nextCtx,
        calls: cur.calls + (billed ? 1 : 0),
        usdIn: cur.usdIn + uIn,
        usdOut: cur.usdOut + uOut,
        usdCr: cur.usdCr + uCr,
        parts: billed ? [...cur.parts, [epoch, callUsd]] : cur.parts,
        eta: nextEta,
      };
      return {
        ...st,
        firstEpoch,
        lastSeen,
        current: nextCur,
        work: closedWork,
        pendingQueue: [...st.pendingQueue, ...parsedCalls],
        openAt: parsedCalls.length > 0 ? epoch : null,
        asstTs: cleanLine ? (tsStr || st.asstTs) : st.asstTs,
        asstText: cleanLine || st.asstText,
        lastCtx: nextCtx,
        eta: nextEta,
      };
    }

    if (rType === "GENERIC") {
      const [add, rem] = parseDiffCounts(content);
      const head = st.pendingQueue[0];
      const rest = st.pendingQueue.slice(1);
      const cMatch = CREATED_AT_RE.exec(content);
      const eMatch = COMPLETED_AT_RE.exec(content);
      const startT = (cMatch ? parseLocalOrUtcStamp(cMatch[1], content) : null) ??
        head?.startedAt ?? epoch;
      const endT = (eMatch ? parseLocalOrUtcStamp(eMatch[1], content) : null) ?? epoch;
      const validSpan = startT !== null && endT !== null && endT > startT;
      const spanItem: readonly Span[] = validSpan ? [[startT, endT]] : [];
      const isWait = head !== undefined && WAITING_TOOL_NAMES.has(head.name);

      const subMatch = SUBAGENT_CREATED_RE.exec(content);
      const newSub: readonly SpawnedSubagent[] = subMatch
        ? [{
          id: subMatch[1],
          logPath: subMatch[2] ?? "",
          role: strVal(head?.args.Role) || subMatch[1].slice(0, 8),
          agentType: strVal(head?.args.TypeName) || "self",
          prompt: strVal(head?.args.Prompt),
          model: strVal(head?.args.Model),
          spawnedAt: startT,
          repliedAt: null,
        }]
        : [];

      const bgMatch = BG_TASK_RE.exec(content);
      const nextBg = new Map(st.bgOpen);
      if (bgMatch) {
        const taskId = bgMatch[1];
        const cmd = strVal(head?.args.CommandLine);
        const summary = strVal(head?.args.toolSummary) || cmd;
        nextBg.set(taskId, {
          id: taskId,
          kind: "bash",
          label: summary.slice(0, 120),
          start: startT,
          command: cmd.slice(0, 300),
        });
      }

      const cur = st.current;
      const nextCur: TurnAcc | null = cur === null ? null : {
        ...cur,
        endEpoch: endT ?? cur.endEpoch,
        tools: [...cur.tools, ...spanItem],
        waiting: isWait ? [...cur.waiting, ...spanItem] : cur.waiting,
        linesAdded: cur.linesAdded + add,
        linesRemoved: cur.linesRemoved + rem,
        childIds: newSub.length > 0
          ? [...cur.childIds, ...newSub.map((s) => s.id)]
          : cur.childIds,
      };

      return {
        ...st,
        firstEpoch,
        lastSeen: endT ?? lastSeen,
        current: nextCur,
        tools: [...st.tools, ...spanItem],
        waiting: isWait ? [...st.waiting, ...spanItem] : st.waiting,
        pendingQueue: rest,
        openAt: endT ?? st.openAt,
        subagents: [...st.subagents, ...newSub],
        bgOpen: nextBg,
      };
    }

    return { ...st, firstEpoch, lastSeen };
  }, emptyMain);

  const allTurnAccs = acc.current ? [...acc.turns, acc.current] : acc.turns;
  const builtTurns: readonly Turn[] = allTurnAccs.map((ta, idx) => {
    const isLast = idx === allTurnAccs.length - 1;
    const endT = isLast && isWorking ? nowEpoch : ta.endEpoch;
    const durS = ta.startEpoch !== null && endT !== null && endT > ta.startEpoch
      ? endT - ta.startEpoch
      : 0;
    const [tToolS, tWaitS] = turnClock(ta.tools, ta.waiting, ta.startEpoch, endT);
    const children = ta.childIds
      .map((cid) => childFolds.get(cid))
      .filter((c): c is AntigravityChildFold => c !== undefined);
    const cFresh = sumNums(children.map((c) => c.fresh));
    const cCr = sumNums(children.map((c) => c.cacheRead));
    const cOut = sumNums(children.map((c) => c.out));
    const cUsdIn = sumNums(children.map((c) => c.usdIn));
    const cUsdOut = sumNums(children.map((c) => c.usdOut));
    const cUsdCr = sumNums(children.map((c) => c.usdCr));
    const cCalls = sumNums(children.map((c) => c.calls));
    const cAdd = sumNums(children.map((c) => c.linesAdded));
    const cRem = sumNums(children.map((c) => c.linesRemoved));
    const cParts = children.flatMap((c) => c.usdParts);
    const cTimes = children.map((c) => {
      const [cb, ct, cw] = threadClock(c.work, c.tools, c.waiting);
      return [firstMax([0, cb - ct - cw]), ct] as const;
    });
    return turn({
      ts: ta.ts,
      text: ta.text,
      fresh: ta.fresh + cFresh,
      cache_write: 0,
      cache_read: ta.cacheRead + cCr,
      out: ta.out + cOut,
      ctx: ta.ctx,
      calls: ta.calls + cCalls,
      dur_s: durS,
      dctx: ta.calls > 0 ? ta.ctx - ta.prevCtx : null,
      usd_in: ta.usdIn + cUsdIn,
      usd_out: ta.usdOut + cUsdOut,
      usd_cr: ta.usdCr + cUsdCr,
      usd_cw: 0,
      reported: true,
      parts: [...ta.parts, ...cParts],
      agent_calls: cCalls,
      agent_ids: ta.childIds,
      tool_s: tToolS,
      blocked_s: tWaitS,
      agent_model_s: sumNums(cTimes.map(([m]) => m)),
      agent_tool_s: sumNums(cTimes.map(([, t]) => t)),
      prompt_id: `turn-${String(ta.index).padStart(4, "0")}`,
      turn_index: ta.index,
      lines_added: ta.linesAdded + cAdd,
      lines_removed: ta.linesRemoved + cRem,
      eta: ta.eta.length === 2 && ta.eta[1] === 0 ? [] : ta.eta,
    });
  });

  const liveWork: readonly Span[] =
    isWorking && acc.openAt !== null && nowEpoch > acc.openAt
      ? [...acc.work, [acc.openAt, nowEpoch]]
      : acc.work;
  const liveTools: readonly Span[] = isWorking
    ? [
      ...acc.tools,
      ...acc.pendingQueue
        .filter((p) => nowEpoch > p.startedAt)
        .map((p) => [p.startedAt, nowEpoch] as const),
    ]
    : acc.tools;
  const liveWaiting: readonly Span[] = isWorking
    ? [
      ...acc.waiting,
      ...acc.pendingQueue
        .filter((p) => nowEpoch > p.startedAt && WAITING_TOOL_NAMES.has(p.name))
        .map((p) => [p.startedAt, nowEpoch] as const),
    ]
    : acc.waiting;
  const [busyS, toolS, waitS] = threadClock(liveWork, liveTools, liveWaiting);

  const ownFresh = sumNums(allTurnAccs.map((t) => t.fresh));
  const ownCr = sumNums(allTurnAccs.map((t) => t.cacheRead));
  const ownOut = sumNums(allTurnAccs.map((t) => t.out));
  const ownParts = allTurnAccs.flatMap((t) => t.parts);
  const ownUsd = sumNums(ownParts.map(([, c]) => c));
  const ownInAll = ownFresh + ownCr;

  const allFresh = sumNums(builtTurns.map((t) => t.fresh));
  const allCr = sumNums(builtTurns.map((t) => t.cache_read));
  const allOut = sumNums(builtTurns.map((t) => t.out));
  const allIn = allFresh + allCr;

  const activeAgentEtas: readonly AgentEta[] = acc.subagents.flatMap((sub) => {
    if (sub.repliedAt !== null) return [];
    const cf = childFolds.get(sub.id);
    if (!cf || cf.eta.length === 0 || cf.eta[1] === 0) return [];
    return [[etaFinish(cf.eta), cf.lastSeen, sub.id] as const];
  });

  const pendingTools = acc.pendingQueue;
  const pendingWait = pendingTools.filter((p) => WAITING_TOOL_NAMES.has(p.name));
  const oldestTool = isWorking && pendingTools.length > 0
    ? firstMin(pendingTools.map((p) => p.startedAt))
    : 0;
  const oldestWait = isWorking && pendingWait.length > 0
    ? firstMin(pendingWait.map((p) => p.startedAt))
    : 0;
  const latestTurn = allTurnAccs.at(-1) ?? null;
  const activeEta = acc.eta.length === 2 && acc.eta[1] === 0 ? [] : acc.eta;

  return {
    transcript: transcript({
      tok_up: Math.trunc(allFresh + W_CACHE_WRITE * 0 + W_CACHE_READ * allCr),
      tok_down: allOut,
      cache_pct: allIn > 0 ? Math.trunc((100 * allCr) / allIn) : -1,
      ctx_tokens: acc.lastCtx,
      user_ts: acc.userTs,
      user_text: acc.userText,
      asst_ts: acc.asstTs,
      asst_text: acc.asstText,
      busy_s: busyS,
      start_s: acc.firstEpoch ?? 0,
      tool_s: toolS,
      blocked_s: waitS,
      turn_s: latestTurn?.startEpoch ?? 0,
      eta: activeEta,
      agent_etas: activeAgentEtas,
      shells: acc.bgOpen.size,
      tool_at: oldestTool,
      wait_at: oldestWait,
      idle_at: !isWorking && acc.lastSeen !== null ? acc.lastSeen : 0,
      last_seen: acc.lastSeen ?? 0,
      own_tok_up: ownInAll > 0 || ownOut > 0
        ? Math.trunc(ownFresh + W_CACHE_READ * ownCr)
        : 0,
      own_tok_down: ownOut,
      own_cache_pct: ownInAll > 0 ? Math.trunc((100 * ownCr) / ownInAll) : -1,
      own_usd: ownUsd,
      own_parts: ownParts,
      lines_added: sumNums(builtTurns.map((t) => t.lines_added)),
      lines_removed: sumNums(builtTurns.map((t) => t.lines_removed)),
      prompt_id: latestTurn ? `turn-${String(latestTurn.index).padStart(4, "0")}` : "",
      turn_index: latestTurn?.index ?? null,
    }),
    turns: builtTurns,
    subagents: acc.subagents,
    bgOpen: [...acc.bgOpen.values()],
    bgEnded: acc.bgEnded,
  };
}
