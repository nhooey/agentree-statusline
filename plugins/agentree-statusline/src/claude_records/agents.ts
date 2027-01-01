// Subagent transcript discovery paths, incremental agent folds, offset state,
// and agent sidecar label parsing.

import { sha256Hex } from "../sha256.ts";
import { isDict, pyGet, pyOr, pyTruthy } from "../py.ts";
import {
  baseName, firstMax, joinPath, printableText, stripSpace,
} from "../exact.ts";
import {
  cmpTuple, etaFinish, tsEpoch, tsEpochMs,
} from "../transcript_math.ts";
import type { AgentEta, AgentRec, Pending, Span } from "../transcript_math.ts";
import { DECODE_FATAL_BOM, DECODE_STRICT, num0 } from "./decode.ts";
import { diffLines, isCompaction } from "./turns.ts";
import { scanBackground } from "./background.ts";
import type { BgTasks } from "./background.ts";
import {
  agentSpan, closeAgentSpan, liveEta, newEtaState, scanToolSpans, splitClock,
} from "./clocks.ts";
import type { EtaState, SpanState } from "./clocks.ts";

/** Where Claude Code keeps this session's agent transcripts.
 *
 * `<project>/<sid>.jsonl` is the session; `<project>/<sid>/subagents/` is
 * everything it spawned.  "" for a path that is not a transcript at all. */
export function _agentDir(transcript: string): string {
  if (!transcript.endsWith(".jsonl")) return "";
  return joinPath(transcript.slice(0, -".jsonl".length), "subagents");
}

/** One record of an agent file that carries usage, as _readAgentFile keeps
 * it: (epoch, promptId, model, fresh, cache write, cache read, out,
 * requestId, offset, lines added, lines removed, epoch ms), the lines being
 * what its tool results wrote since the usage record before, and the last
 * its stamp to the millisecond (tsEpochMs). */
export type AgentRaw = readonly [number | null, unknown, unknown, number,
  number, number, number, unknown, number, number, number, number | null];

/** One agent file's part of agentRecords, read from it alone. */
export interface AgentReading {
  readonly recs: readonly AgentRaw[];
  readonly work: readonly Span[];
  readonly tools: readonly Span[];
  readonly waiting: readonly Span[];
  readonly eta: readonly [number | null, number | null] | null;
}

/** Every billed request an agent of this session made, in stamp order.
 *
 * Nothing an agent bills is in the session's own transcript; it is in the
 * files agentFiles lists, and every reader that adds up a transcript reads
 * these as well, or it is reading the main thread and calling it the
 * session.
 *
 * WHICH TURN each record belongs to is the `promptId` of the
 * main-transcript turn that spawned the agent, carried on the agent's USER
 * records and carried forward record by record, because an agent a later
 * turn resumed gets a second one.  Skipped: records whose usage is all
 * zero, the `<synthetic>` API-error placeholders.  Deduped first-wins on
 * requestId across every file together, and against the main transcript
 * when the caller passes its `seen` set.
 *
 * `offset` is the byte position after the record's own line: what the Stop
 * hook stores to say "I have reported everything up to here", in bytes
 * because files that flush on their own schedules share no clock.  Each
 * record carries the agent's 🤖 and 🔧 since the one before it, by
 * splitClock; a record deduped away hands its time on to the next one this
 * file keeps.  `etas` is an out-parameter: for every agent still answering
 * with a live ETA, (finish epoch, its last record's epoch).
 *
 * The pure core: `files` is each agent file with its reading, as
 * _agentFileReadings gives them. */
export function agentRecordsOf(
  files: readonly (readonly [string, AgentReading])[],
  seen: Set<unknown> | null = null,
  etas: AgentEta[] | null = null,
): AgentRec[] {
  seen = seen ?? new Set();
  const out: AgentRec[] = [];
  for (const [path, got] of files) {
    const first = out.length;
    // A record dropped below hands what its results wrote on to the next
    // one this file keeps, as splitClock hands on its time.
    let added = 0, removed = 0;
    for (const [epoch, pid, model, fresh, cw, cr, o, k, pos, la, lr, ms] of
      got.recs) {
      added += la;
      removed += lr;
      if (seen.has(k)) continue;
      seen.add(k);
      if (!(pyTruthy(fresh) || pyTruthy(cw) || pyTruthy(cr) ||
            pyTruthy(o))) continue;
      out.push({ epoch, ms: ms ?? null, prompt_id: pid, model, fresh,
        cache_write: cw, cache_read: cr, out: o, request_id: k, path,
        offset: pos, model_s: 0.0, tool_s: 0.0, lines_added: added,
        lines_removed: removed });
      added = removed = 0;
    }
    if (etas !== null && got.eta !== null) {
      etas.push([got.eta[0], got.eta[1], agentLabelId(path)]);
    }
    const cuts: number[] = [];
    let cut = -Infinity;
    for (const a of out.slice(first)) {
      cut = a.epoch !== null ? firstMax([cut, a.epoch]) : cut;
      cuts.push(cut);
    }
    const split = splitClock(got.work, got.tools, got.waiting, cuts);
    split.forEach(([m, tl], i) => {
      out[first + i] = { ...out[first + i], model_s: m, tool_s: tl };
    });
  }
  // Stamp order across files, unparseable stamps last: the fold-in walks
  // turns forward and a record that cannot be placed in time is handed to
  // the last turn rather than the first.
  const key = (a: AgentRec): [number, number] =>
    [a.epoch === null ? 1 : 0, pyOr(a.epoch, 0.0) as number];
  return out.sort((a, b) => cmpTuple(key(a), key(b)));
}

/** Split `data` into lines as a binary file iterates: each up to and
 * including its "\n", the last one without. */
function* byteLines(data: Uint8Array): Generator<Uint8Array> {
  let s = 0;
  while (s < data.length) {
    let e = data.indexOf(10, s);
    e = e < 0 ? data.length : e + 1;
    yield data.subarray(s, e);
    s = e;
  }
}

/** One agent file's part of agentRecords, from its bytes alone.
 *
 * Everything here depends on this file's bytes and nothing else, which is
 * what lets _agentFileReadings keep it from one render to the next.  So it
 * stops short of the two steps that look across files: `recs` holds every
 * record that carries usage, zero bills and repeated requestIds included,
 * and agentRecordsOf dedupes them and cuts the clock at the ones it keeps.
 * `work`, `tools` and `waiting` are that clock's spans, and `eta` is the
 * file's live ETA, or null.  A line that is not UTF-8 is skipped, as
 * json.loads skips it when handed bytes. */
export function _readAgentBytes(data: Uint8Array): AgentReading {
  const fold = newAgentFold();
  foldAgentBytes(fold, data, true);
  return agentReadingOf(fold);
}

/** _readAgentBytes's fold, kept between reads of a growing file so each
 * reads only what was appended: `pos` is how far into the file it has
 * folded, at a line's end.  agent_fold.ts saves it as text.  Besides what
 * agentRecordsOf reads, it keeps what the agent panel reads
 * (agentUsageOf): the compactions, the last stamp, the API-error flag,
 * the cwd, the block count, the open background tasks and the effort of
 * the last request it bills; and what the band's tree reads, the
 * background tasks open and closed (`bg`).  `keys`
 * is the request ids in `recs`, for that effort; it is not saved, and is
 * rebuilt on a load. */
export interface AgentFold {
  pid: unknown;
  etaState: EtaState;
  spanState: SpanState;
  readonly work: Span[];
  readonly pending: Pending;
  readonly tools: Span[];
  readonly waiting: Span[];
  readonly recs: AgentRaw[];
  readonly wrote: Set<string>;
  added: number;
  removed: number;
  pos: number;
  compactions: number;
  lastSeen: number | null;
  apiError: boolean;
  cwd: string;
  blocks: number;
  readonly bg: BgTasks;
  effort: unknown;
  readonly keys: Set<unknown>;
}

export function newAgentFold(): AgentFold {
  return { pid: "", etaState: newEtaState(), spanState: [null, null],
    work: [], pending: new Map(), tools: [], waiting: [], recs: [],
    wrote: new Set(), added: 0, removed: 0, pos: 0, compactions: 0,
    lastSeen: null, apiError: false, cwd: "", blocks: 0,
    bg: new Map(), effort: "", keys: new Set() };
}

/** A copy of `fold` that folds on apart from it. */
export function copyAgentFold(fold: AgentFold): AgentFold {
  return { ...fold, etaState: [fold.etaState[0], fold.etaState[1],
    fold.etaState[2], fold.etaState[3]],
  spanState: [fold.spanState[0], fold.spanState[1]],
  work: fold.work.slice(), pending: new Map(fold.pending),
  tools: fold.tools.slice(), waiting: fold.waiting.slice(),
  recs: fold.recs.slice(), wrote: new Set(fold.wrote),
  bg: new Map(fold.bg), keys: new Set(fold.keys) };
}

/** Fold `data`, the file's bytes from `fold.pos` on, into `fold`.  Short
 * of `last`, a line with no newline yet is left for the next read, as one
 * still being written. */
export function foldAgentBytes(fold: AgentFold, data: Uint8Array,
  last = false): void {
  for (const line of byteLines(data)) {
    if (!last && line[line.length - 1] !== 10) break;
    let r: unknown;
    try {
      r = JSON.parse(DECODE_STRICT.decode(line));
    } catch {
      r = null;
    }
    foldAgentRecord(fold, line.length, r);
  }
}

/** A block Claude Code draws as a ⏺: a tool call, or text with something
 * in it. */
function isBlock(b: unknown): boolean {
  if (!isDict(b)) return false;
  const type = pyGet(b, "type"), text = pyGet(b, "text");
  return type === "tool_use" ||
    (type === "text" && typeof text === "string" && stripSpace(text) !== "");
}

/** Fold one line of the file into `fold`: `length` its bytes, its newline
 * included, and `r` what it parsed to, null for a line that did not. */
function foldAgentRecord(fold: AgentFold, length: number,
  r: unknown): void {
  fold.pos += length;
  if (!isDict(r)) return;
  if (isCompaction(r)) fold.compactions += 1;
  const t = tsEpoch(pyOr(pyGet(r, "timestamp"), ""));
  if (t !== null) fold.lastSeen = t;
  const cwd = pyGet(r, "cwd");
  if (typeof cwd === "string" && cwd) fold.cwd = cwd;
  liveEta(r, fold.etaState);
  agentSpan(r, fold.spanState, fold.work);
  scanToolSpans(r, fold.pending, fold.tools, fold.waiting);
  scanBackground(r, fold.bg);
  const [a, d] = diffLines(r, fold.wrote);
  fold.added += a;
  fold.removed += d;
  if (pyGet(r, "type") === "user") {
    fold.pid = pyOr(pyGet(r, "promptId"), fold.pid);
    return;
  }
  if (pyGet(r, "type") !== "assistant") return;
  fold.apiError = pyTruthy(pyGet(r, "isApiErrorMessage"));
  const m = pyOr(pyGet(r, "message"), {});
  const content = isDict(m) ? pyGet(m, "content") : null;
  if (Array.isArray(content)) {
    for (const b of content) if (isBlock(b)) fold.blocks += 1;
  }
  const u = pyGet(m, "usage");
  if (!pyTruthy(u)) return;
  const k = pyOr(pyOr(pyGet(r, "requestId"), pyGet(m, "id")), "?");
  const ts = pyOr(pyGet(r, "timestamp"), "");
  const rec: AgentRaw = [tsEpoch(ts),
    fold.pid, pyGet(m, "model") ?? null, num0(pyGet(u, "input_tokens")),
    num0(pyGet(u, "cache_creation_input_tokens")),
    num0(pyGet(u, "cache_read_input_tokens")),
    num0(pyGet(u, "output_tokens")), k, fold.pos, fold.added,
    fold.removed, tsEpochMs(ts)];
  fold.recs.push(rec);
  fold.added = fold.removed = 0;
  // _dedupeUsage's choice, first wins, of what the panel bills.
  if (!fold.keys.has(k)) {
    fold.keys.add(k);
    if (rec[3] || rec[4] || rec[5] || rec[6]) {
      fold.effort = pyOr(pyGet(r, "effort"), fold.effort);
    }
  }
}

/** The reading `fold` comes to so far, its open span closed on a copy so
 * the fold can go on. */
export function agentReadingOf(fold: AgentFold): AgentReading {
  const work = fold.work.slice();
  closeAgentSpan([fold.spanState[0], fold.spanState[1]], work);
  const etaState = fold.etaState;
  let eta: [number | null, number | null] | null = null;
  if (etaState[0].length && !etaState[1]) {
    eta = [etaFinish(etaState[0]), etaState[2]];
  }
  return { recs: fold.recs.slice(), work, tools: fold.tools.slice(),
    waiting: fold.waiting.slice(), eta };
}

/** Where the Stop hook records how far into each agent file it reported.
 *
 * Per session, in private application state.  A one-way digest keeps a raw
 * transcript/session id out of the path. */
export function _agentStatePath(transcript: string, stateDir: string): string {
  let sid = baseName(transcript);
  if (sid.endsWith(".jsonl")) sid = sid.slice(0, -".jsonl".length);
  const digest = sha256Hex("claude-agent-offsets\0" + sid);
  return joinPath(stateDir, "claude-agent-offsets-" + digest + ".json");
}

/** agentOffsets' reading of the file's text: the byte offset the last Stop
 * reported each agent file up to, or null for a file that is not a JSON
 * object.  A value must be an int, and a bool counts as one.  Throws on
 * text that will not parse, which the reader takes as no file. */
export function agentOffsetsOf(text: string): Map<string, number> | null {
  const d: unknown = JSON.parse(text);
  if (!isDict(d)) return null;
  const out = new Map<string, number>();
  for (const [k, v] of Object.entries(d)) {
    if (typeof v === "boolean") out.set(k, v ? 1 : 0);
    else if (typeof v === "number" && Number.isInteger(v)) out.set(k, v);
  }
  return out;
}

/** The id off an agent file's `agent-<id>.jsonl`, else "". */
export function agentLabelId(path: string): string {
  const base = baseName(path);
  return base.startsWith("agent-") && base.endsWith(".jsonl") &&
    base.length >= "agent-".length + ".jsonl".length
    ? base.slice("agent-".length, -".jsonl".length) : "";
}

/** agentLabel's reading: the id off `agent-<id>.jsonl`, and the name
 * `meta`, the bytes of its `.meta.json` sidecar or null for none, gives:
 * its description, else its agentType, else "". */
export function agentLabelOf(path: string, meta: Uint8Array | null):
  [string, string] {
  let d: unknown = null;
  if (meta !== null) {
    try {
      d = JSON.parse(DECODE_FATAL_BOM.decode(meta));
    } catch {
      // A sidecar that will not parse: the id alone.
    }
  }
  return agentLabelOfMeta(path, d);
}

/** agentLabelOf's label from what the sidecar parsed to, `d`, null for
 * none or one that would not parse. */
export function agentLabelOfMeta(path: string, d: unknown): [string, string] {
  const aid = agentLabelId(path);
  return [aid, isDict(d) ? printableText(pyOr(pyOr(pyGet(d, "description"),
    pyGet(d, "agentType")), "")) : ""];
}

/** A label read with no sidecar: the id alone.  turnsOf's default, since
 * reading the sidecar is the caller's: agentLabel in Node, the plugin's own
 * read in the plugin. */
export function noSidecar(path: string): [string, string] {
  return agentLabelOf(path, null);
}
