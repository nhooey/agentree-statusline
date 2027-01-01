// Incremental status-line transcript fold and Transcript state projection.

import { isDict, pyDig, pyGet, pyOr, pyTruthy } from "../py.ts";
import { firstMin, printableText, stripSpace } from "../exact.ts";
import {
  P_CR, P_OUT, W_CACHE_READ, W_CACHE_WRITE, squash, threadClock, transcript,
  tsEpoch,
} from "../transcript_math.ts";
import type {
  AgentEta, AgentRec, Pending, Rec, Span, Transcript,
} from "../transcript_math.ts";
import { _usd, num0 } from "./decode.ts";
import {
  _stampTurnId, diffLines, endsTurn, isCompaction, isWork, newTurnGate,
  queueStep, summaryTokens, turnOpens,
} from "./turns.ts";
import type { TurnGate, TurnId } from "./turns.ts";
import { openKinds, scanAgentEnd, scanBackground } from "./background.ts";
import type { BgTasks } from "./background.ts";
import {
  WAITING_TOOLS, liveEta, newEtaState, openToolSpans, scanToolSpans,
} from "./clocks.ts";
import type { EtaState } from "./clocks.ts";

// What postTokens leaves out of a reading, when the transcript has no
// reading before its compaction to take it from: the median over 520 local
// compactions.  See the 🧠 estimate in transcriptOf.
const COMPACT_OVERHEAD = 46000;

/** The agents' ETAs as (finish, last record), less each agent the main
 * transcript says ended after its last record. */
function liveAgentEtasOf(ends: ReadonlyMap<string, number>,
  etas: readonly AgentEta[]): AgentEta[] {
  return etas.filter(([, last, aid]) => !(aid !== undefined &&
    ends.has(aid) && last !== null && ends.get(aid)! >= last))
    .map(([f, last]) => [f, last]);
}

/** One pass for the status line: totals, cache rate, context, last texts.
 *
 * The token totals and the cache rate count what the session's AGENTS
 * billed as well — `agents` is agentRecords' reading of the files beside
 * the transcript — because it was billed.  Time does NOT: busy, tool and
 * waiting time are this thread's own, off this
 * file alone — see threadClock.  With a `now`, a tool call still running
 * counts to it; see openToolSpans.  Context size does NOT either: it is a
 * reading of THIS window, the one 🧠 is watched to decide when to compact.
 *
 * The pure core; readTranscript reads the file and the agents.  A fold of
 * every record, finished: see foldTranscript and transcriptFinish. */
export function transcriptOf(records: readonly Rec[],
  agents: readonly AgentRec[], agent_etas: readonly AgentEta[] = [],
  now: number | null = null): Transcript {
  return transcriptFinish(foldTranscriptAll(records), agents, agent_etas,
    now);
}

/** A part of the main thread's own bill: [epoch, dollars], or for a
 * compaction [epoch, [cache-read dollars, output dollars]], whose output
 * its summary fills in once it arrives. */
export type OwnPart = [number | null, number] |
  [number | null, [number, number]];

/** What transcriptOf carries from one record of the main transcript to the
 * next.  foldTranscript adds a record to it, and transcriptFinish reads the
 * figures off it and leaves it as it was, so the fold can go on: nothing
 * here depends on the agents or the clock, which only the finish is
 * handed. */
export interface TranscriptFold {
  /** The request ids _dedupeUsage has kept, first wins. */
  reqs: Set<unknown>;
  /** The main thread's own token sums. */
  fresh: number;
  cwrite: number;
  cread: number;
  down: number;
  parts: OwnPart[];
  /** The index in `parts` of the compaction a summary would price. */
  compacting: number | null;
  /** The open turn's [stamp, text, calls]. */
  opener: [unknown, string, number] | null;
  ownEst: boolean;
  ctx: number;
  firstCtx: number;
  ctxEst: boolean;
  userTs: unknown;
  userText: string;
  asstTs: unknown;
  asstText: unknown;
  /** The clock: closed turns' spans, every answered tool call's, and the
   * waiting ones among them. */
  spans: Span[];
  tools: Span[];
  blocked: Span[];
  pending: Pending;
  first: number | null;
  openAt: number | null;
  prev: number | null;
  etaState: EtaState;
  queued: number;
  compactions: number;
  /** scanBackground's, for the counts and the band's tree. */
  bg: BgTasks;
  idleAt: number;
  lastSeen: number;
  /** The turn opened last, for its promptId alone. */
  opened: TurnId;
  /** The tool-use ids diffLines has counted. */
  wrote: Set<string>;
  added: number;
  removed: number;
  /** scanAgentEnd's, for liveAgentEtasOf. */
  ends: Map<string, number>;
  /** turnOpens's, for every walk foldTranscript makes. */
  gate: TurnGate;
  /** The session's latest `custom-title`, `agent-name` and `agent-color`,
   * foldSessionName's. */
  title: string;
  agentName: string;
  color: string;
}

export function newTranscriptFold(): TranscriptFold {
  return { reqs: new Set(), fresh: 0, cwrite: 0, cread: 0, down: 0,
    parts: [], compacting: null, opener: null, ownEst: false, ctx: 0,
    firstCtx: 0, ctxEst: false, userTs: "", userText: "", asstTs: "",
    asstText: "", spans: [], tools: [], blocked: [], pending: new Map(),
    first: null, openAt: null, prev: null, etaState: newEtaState(),
    queued: 0, compactions: 0, bg: new Map(), idleAt: 0.0,
    lastSeen: 0.0, opened: { pid: "", tidx: null }, wrote: new Set(),
    added: 0, removed: 0, ends: new Map(), gate: newTurnGate(), title: "",
    agentName: "", color: "" };
}

/** `records` folded into `f`, a fresh fold by default. */
export function foldTranscriptAll(records: readonly Rec[],
  f: TranscriptFold = newTranscriptFold()): TranscriptFold {
  for (const r of records) foldTranscript(f, r);
  return f;
}

/** A copy of `f` that folding on leaves `f` as it was. */
function copyTranscriptFold(f: TranscriptFold): TranscriptFold {
  return { ...f, reqs: new Set(f.reqs),
    parts: f.parts.map(([e, c]): OwnPart =>
      Array.isArray(c) ? [e, [c[0], c[1]]] : [e, c]),
    opener: f.opener && [f.opener[0], f.opener[1], f.opener[2]],
    spans: f.spans.slice(), tools: f.tools.slice(),
    blocked: f.blocked.slice(), pending: new Map(f.pending),
    etaState: [f.etaState[0].slice(), f.etaState[1], f.etaState[2],
      f.etaState[3]],
    bg: new Map(f.bg), opened: { ...f.opened },
    wrote: new Set(f.wrote), ends: new Map(f.ends),
    gate: [f.gate[0], f.gate[1], f.gate[2], f.gate[3]] };
}

/** `f` with `tail` folded in, on a copy where there is a tail: the records
 * of a last line with no newline yet, which can be half written.  The fold
 * itself takes whole lines only, and a half-written line is rare, so the
 * copy's cost is rare too. */
export function transcriptFoldWith(f: TranscriptFold,
  tail: readonly Rec[]): TranscriptFold {
  return tail.length ? foldTranscriptAll(tail, copyTranscriptFold(f)) : f;
}

/** Fold one record of the main transcript into `f`: each of transcriptOf's
 * walks, a step each. */
export function foldTranscript(f: TranscriptFold, r: Rec): void {
  // _dedupeUsage's choice: the first record with usage under its id.
  let kept = false;
  if (pyTruthy(pyDig(r, "message", "usage"))) {
    const k = pyOr(pyOr(pyGet(r, "requestId"), pyDig(r, "message", "id")),
      "?");
    if (!f.reqs.has(k)) {
      f.reqs.add(k);
      kept = true;
    }
  }
  scanAgentEnd(r, f.ends);
  // Whether `r` opens a turn, asked once: the gate moves as it answers.
  const text = turnOpens(r, f.gate);
  foldOwnParts(f, r, kept, text);
  foldContext(f, r, kept);
  foldLastTexts(f, r);
  foldSessionName(f, r);
  foldClock(f, r, text !== null);
}

/** The session's name and colour, as Claude Code writes them each time
 * it names or colours the session (/rename, /color) and again on every
 * resume: the latest `custom-title`, the latest `agent-name`, and the
 * latest `agent-color`, "default" being none.  The name is the title,
 * else the agent name (transcriptFinish). */
function foldSessionName(f: TranscriptFold, r: Rec): void {
  const t = pyGet(r, "type");
  if (t === "custom-title") {
    const v = pyGet(r, "customTitle");
    if (typeof v === "string") f.title = v;
  } else if (t === "agent-name") {
    const v = pyGet(r, "agentName");
    if (typeof v === "string") f.agentName = v;
  } else if (t === "agent-color") {
    const v = pyGet(r, "agentColor");
    if (typeof v === "string") f.color = v === "default" ? "" : v;
  }
}

/** The main thread's own parts, its requests and its compactions, in one
 * walk so each compaction falls in its place.  A compaction is priced as
 * readTurns prices its turn, preTokens at the cache-read rate and the
 * summary's estimated output once it arrives while no turn has opened
 * since, and stamped where readTurns stamps that turn: at the /compact
 * prompt that asked for it, where one is open with no calls, else at the
 * boundary.  `text` is the prompt `r` opens a turn with, or null. */
function foldOwnParts(f: TranscriptFold, r: Rec, kept: boolean,
  text: string | null): void {
  if (text !== null) {
    f.opener = [pyOr(pyGet(r, "timestamp"), ""), text, 0];
    f.compacting = null;
  } else if (pyGet(r, "subtype") === "compact_boundary") {
    const md = pyOr(pyGet(r, "compactMetadata"), {});
    const opener = f.opener;
    const at: unknown = opener !== null && !opener[2] &&
      stripSpace(opener[1]) === "/compact" ? opener[0]
      : pyOr(pyGet(r, "timestamp"), "");
    f.compacting = f.parts.length;
    f.parts.push([tsEpoch(at), [num0(pyGet(md, "preTokens")) * P_CR, 0.0]]);
    f.ownEst = true;
    // The compaction is the open turn now, with a call, as readTurns
    // makes it: a second boundary opens another.
    f.opener = [at, "", 1];
  } else if (pyTruthy(pyGet(r, "isCompactSummary")) &&
    f.compacting !== null) {
    const c = pyDig(r, "message", "content");
    if (typeof c === "string") {
      (f.parts[f.compacting][1] as [number, number])[1] =
        summaryTokens(c) * P_OUT;
    }
  }
  if (!kept) return;
  const u = pyDig(r, "message", "usage");
  f.fresh += num0(pyGet(u, "input_tokens"));
  f.cwrite += num0(pyGet(u, "cache_creation_input_tokens"));
  f.cread += num0(pyGet(u, "cache_read_input_tokens"));
  f.down += num0(pyGet(u, "output_tokens"));
  if (f.opener !== null) f.opener[2] += 1;
  // Priced per record at its own model, as readTurns prices it.
  const d = _usd(pyDig(r, "message", "model"),
    num0(pyGet(u, "input_tokens")),
    num0(pyGet(u, "cache_creation_input_tokens")),
    num0(pyGet(u, "cache_read_input_tokens")),
    num0(pyGet(u, "output_tokens")));
  f.parts.push([tsEpoch(pyOr(pyGet(r, "timestamp"), "")),
    0 + d[0] + d[1] + d[2] + d[3]]);
}

/** The context reading, walked over every record rather than the kept
 * requests alone, so a compaction boundary falls in its place among the
 * readings. */
function foldContext(f: TranscriptFold, r: Rec, kept: boolean): void {
  if (pyGet(r, "isSidechain") === true) return;
  if (isCompaction(r)) {
    // A compaction writes no usage record, so until the next request the
    // last reading is the size from BEFORE it.  postTokens is the
    // compacted conversation alone; what it leaves out is the system
    // prompt, the tools and the files re-attached after it, which the
    // session's first reading carries too, or COMPACT_OVERHEAD without
    // one.
    const post = num0(pyDig(r, "compactMetadata", "postTokens"));
    if (post) {
      f.ctx = post + (f.firstCtx || COMPACT_OVERHEAD);
      f.ctxEst = true;
    }
    return;
  }
  if (!kept) return;
  const u = pyDig(r, "message", "usage");
  // Skip a request whose usage is all zero: that is how an interrupted
  // request is recorded, and letting it win the last-write would blank
  // the 🧠 cell for the rest of the session.
  const c = num0(pyGet(u, "input_tokens")) +
    num0(pyGet(u, "cache_creation_input_tokens")) +
    num0(pyGet(u, "cache_read_input_tokens"));
  if (c) {
    f.ctx = c;
    f.ctxEst = false;
    f.firstCtx = f.firstCtx || c;
  }
}

/** The last prompt typed and the last text the assistant wrote. */
function foldLastTexts(f: TranscriptFold, r: Rec): void {
  const c = pyDig(r, "message", "content");
  if (pyGet(r, "type") === "user" && pyGet(r, "userType") === "external" &&
    typeof c === "string" && c.length > 0 && !c.startsWith("<")) {
    f.userTs = pyOr(pyGet(r, "timestamp"), "");
    f.userText = c;
  }
  if (pyGet(r, "type") === "assistant") {
    const blocks = pyOr(pyDig(r, "message", "content"), []);
    if (Array.isArray(blocks)) {
      const texts = blocks.filter((b) => isDict(b) &&
        pyGet(b, "type") === "text");
      if (texts.length) {
        f.asstText = pyOr(pyGet(texts[texts.length - 1], "text"), "");
        f.asstTs = pyOr(pyGet(r, "timestamp"), "");
      }
    }
  }
}

/** Time spent ANSWERING, which is not the time the session has existed.
 * A turn runs from the prompt that opens it to the last record before the
 * next prompt, so summing those spans counts the working time and skips
 * every gap where the session sat waiting for someone to type.  With the
 * queue, the ETA (see liveEta), the background tasks, the idle and what
 * the tool results wrote. */
function foldClock(f: TranscriptFold, r: Rec, opens: boolean): void {
  f.queued = Math.max(0, f.queued + queueStep(r));
  f.compactions += isCompaction(r) ? 1 : 0;
  scanToolSpans(r, f.pending, f.tools, f.blocked);
  const [a, d] = diffLines(r, f.wrote);
  f.added += a;
  f.removed += d;
  // The tag the start line prints: the promptId and turnIndex of the
  // turn opened last, read as readTurns reads a turn's.
  if (opens) f.opened = { pid: "", tidx: null };
  _stampTurnId(f.opened, r);
  if (pyGet(r, "isSidechain") !== true) {
    liveEta(r, f.etaState, opens);
    scanBackground(r, f.bg);
  }
  const t = tsEpoch(pyOr(pyGet(r, "timestamp"), ""));
  if (t === null) return;
  if (f.first === null) f.first = t;
  if (pyGet(r, "isSidechain") !== true) {
    f.lastSeen = t;
    // The answer ending opens the idle; the next request or tool
    // result, or a prompt, closes it.  Not any work record: Claude Code
    // writes system records after the end.
    if (endsTurn(r)) f.idleAt = t;
    else if (pyGet(r, "type") === "assistant" || opens ||
      (pyGet(r, "type") === "user" &&
        Array.isArray(pyDig(r, "message", "content")))) {
      f.idleAt = 0.0;
    }
  }
  if (opens) {
    if (f.openAt !== null && f.prev! > f.openAt) {
      f.spans.push([f.openAt, f.prev!]);
    }
    f.openAt = f.prev = t;
  } else if (f.openAt !== null && isWork(r)) {
    f.prev = t;
  }
}

/** transcriptOf's figures off a fold, with what is only known at render:
 * the agents' records and ETAs, and `now`.  `f` is left as it was.  The
 * agents are added after every main record, as the whole fold adds them,
 * so the floats come out the same. */
export function transcriptFinish(f: TranscriptFold,
  agents: readonly AgentRec[], agent_etas: readonly AgentEta[] = [],
  now: number | null = null): Transcript {
  agent_etas = liveAgentEtasOf(f.ends, agent_etas);
  let { fresh, cwrite, cread, down } = f;
  // A compaction's two halves summed as turnCost sums its turn's: the
  // output, then the cache read.
  const own_parts = f.parts.map(([e, c]): [number | null, number] =>
    [e, Array.isArray(c) ? c[1] + c[0] : c]);
  let ownUsd = 0;
  for (const [, c] of own_parts) ownUsd += c;
  // The main thread's own figures, before the agents are added.
  const ownIn = fresh + cwrite + cread;
  const ownUp = Math.trunc(fresh + W_CACHE_WRITE * cwrite +
    W_CACHE_READ * cread);
  const ownDown = down;
  const ownCache = ownIn > 0 ? Math.trunc(100 * cread / ownIn) : -1;
  for (const a of agents) {
    fresh += a.fresh;
    cwrite += a.cache_write;
    cread += a.cache_read;
    down += a.out;
  }
  const inAll = fresh + cwrite + cread;

  const { openAt, prev } = f;
  const spans = f.spans.slice();
  if (openAt !== null && prev! > openAt) spans.push([openAt, prev!]);
  // The oldest call still running, for the 🛫 cell: only one asked for in
  // the turn still open, since an older one left unanswered was cut off.
  const running: number[] = [], waits: number[] = [];
  for (const [t, name] of f.pending.values()) {
    if (!pyTruthy(openAt) || t < openAt!) continue;
    (WAITING_TOOLS.has(name) ? waits : running).push(t);
  }
  const tools = f.tools.slice(), blocked = f.blocked.slice();
  if (now !== null) openToolSpans(f.pending, now, tools, blocked);
  const [busy, tool, blocked_s] = threadClock(spans, tools, blocked);
  const min = (xs: number[]) => xs.reduce((a, b) => firstMin([a, b]));
  const etaState = f.etaState;
  const background = openKinds(f.bg).map(([, k]) => k);
  const first = f.first;
  const { ctx, userTs: user_ts, userText: user_text, asstTs: asst_ts,
    asstText: asst_text } = f;

  return transcript({
    busy_s: busy,
    // The first STAMPED record, not records[0]: a transcript can open with
    // an unstamped one.
    start_s: pyOr(first, 0.0) as number,
    tok_up: Math.trunc(fresh + W_CACHE_WRITE * cwrite + W_CACHE_READ * cread),
    tok_down: down,
    // -1 is a sentinel meaning "no usage data at all", which renders as no
    // segment rather than as a zero.
    cache_pct: inAll > 0 ? Math.trunc(100 * cread / inAll) : -1,
    ctx_tokens: ctx,
    ctx_est: f.ctxEst,
    user_ts: printableText(user_ts),
    user_text: squash(user_text),
    asst_ts: printableText(asst_ts),
    asst_text: squash(printableText(asst_text)),
    tool_s: tool,
    blocked_s,
    turn_s: pyOr(openAt, 0.0) as number,
    eta: etaState[1] ? [] : etaState[0].slice(),
    agent_etas: [...agent_etas],
    queued: f.queued,
    compactions: f.compactions,
    shells: background.filter((k) => k === "bash").length,
    monitors: background.filter((k) => k === "monitor").length,
    tool_at: now !== null && running.length ? min(running) : 0.0,
    wait_at: now !== null && waits.length ? min(waits) : 0.0,
    idle_at: now !== null ? f.idleAt : 0.0,
    last_seen: now !== null ? f.lastSeen : 0.0,
    own_tok_up: ownUp,
    own_tok_down: ownDown,
    own_cache_pct: ownCache,
    own_usd: ownUsd,
    own_parts,
    own_est: f.ownEst,
    lines_added: f.added,
    lines_removed: f.removed,
    prompt_id: f.opened.pid,
    turn_index: f.opened.tidx,
    session_name: stripSpace(squash(stripSpace(f.title) ? f.title
      : f.agentName)),
    session_color: f.color,
  });
}
