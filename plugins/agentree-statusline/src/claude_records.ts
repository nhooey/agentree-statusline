// Claude payload records and transcript/accounting parser facade.
//
// A record's fields keep snake_case names, as claude_sources.ts's do, so
// the shared cases compare a record as it is.  This module owns Claude-specific
// JSONL interpretation and price accounting with no terminal rendering,
// organized into pure submodules under `./claude_records/`.
//
// Every reader that takes a path is a thin edge over a pure core that
// takes the bytes or the parsed records (`_recordsOf`, `transcriptOf`,
// `turnsOf`, ...), so the plugin can feed it what its own handlers read.
// The state directory, the clock and the cache version are arguments, never
// read from the environment here.

export {
  BG_ENDED_KEEP, BG_NEWLINE,
  EMPTY_TRANSCRIPT, ETA_LINE, NO_CACHE_SHARES, NO_GIT, NO_LIMITS, P_CR, P_OUT,
  W_CACHE_READ, W_CACHE_WRITE, _stampUtc, cacheShares,
  etaFinish, etaJson, etaOfJson, netToolSeconds, parseEtaReport,
  squash, threadClock, threadMode, tsEpoch, tsEpochMs, turn,
  turnClock, turnModelS, turnTimes, unionSeconds,
} from "./transcript_math.ts";
export type {
  AgentEta, AgentRec, BgKind, BgTask, CacheShares, EtaReport, Git, Limits,
  Payload, Pending, Rec, Span, ThreadMode, Transcript, Turn,
} from "./transcript_math.ts";

export {
  _dedupeUsage, _first, _num, _price, _recordsOf, _usd, readPayload,
} from "./claude_records/decode.ts";

export {
  agentDiff, commandLabel, commandName, endsTurn, isCompaction, isWork,
  newTurnGate, opensTurn, queueStep, queuedText, summaryTokens, turnOpens,
  turnStartText,
} from "./claude_records/turns.ts";

export {
  MONITOR_EXPIRED, TASK_ENDED, backgroundCommand, backgroundLabel,
  backgroundOutput, backgroundTasks, bgStep, endedTasks, notificationText,
  openKinds, scanAgentEnd, scanBackground, taskEvent, taskExit,
} from "./claude_records/background.ts";
export type { BgEntry, BgEvent, BgTasks } from "./claude_records/background.ts";

export {
  WAITING_TOOLS, agentSpan, closeAgentSpan, etaReport, liveEta, newEtaState,
  openToolSpans, scanToolSpans, splitClock, toolSpans,
} from "./claude_records/clocks.ts";
export type { EtaState, SpanState } from "./claude_records/clocks.ts";

export {
  _agentDir, _agentStatePath, _readAgentBytes, agentLabelId, agentLabelOf,
  agentLabelOfMeta, agentOffsetsOf, agentReadingOf, agentRecordsOf,
  copyAgentFold, foldAgentBytes, newAgentFold,
} from "./claude_records/agents.ts";
export type {
  AgentFold, AgentRaw, AgentReading,
} from "./claude_records/agents.ts";

export {
  INBOX_MARKS, SEND_QUEUED_MARK, inboxDeliveriesOf, inboxDelivery,
  inboxSendsOf, inboxTally, markedRecordsOf, queuedSend,
} from "./claude_records/inbox.ts";

export {
  foldTranscript, foldTranscriptAll, newTranscriptFold, transcriptFinish,
  transcriptFoldWith, transcriptOf,
} from "./claude_records/transcript_fold.ts";
export type {
  OwnPart, TranscriptFold,
} from "./claude_records/transcript_fold.ts";

export {
  foldTurns, foldTurnsAll, newTurnsFold, openTurn, turnsFinish, turnsFoldWith,
  turnsOf,
} from "./claude_records/turns_fold.ts";
export type { TurnBuild, TurnsFold } from "./claude_records/turns_fold.ts";
