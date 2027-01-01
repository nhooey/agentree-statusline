// Cost-line turn segmentation, subagent billing attribution, and Turn projection.

import { pyDig, pyGet, pyOr, pyTruthy } from "../py.ts";
import { cmpStr, printableText, stripSpace } from "../exact.ts";
import {
  P_CR, P_OUT, _stampUtc, tsEpoch, turn, turnClock,
} from "../transcript_math.ts";
import type {
  AgentRec, Pending, Rec, Span, Turn,
} from "../transcript_math.ts";
import { _usd, num0, numGet } from "./decode.ts";
import {
  _stampTurnId, diffLines, isWork, newTurnGate, openerLabel, summaryTokens,
  turnOpens,
} from "./turns.ts";
import type { TurnGate } from "./turns.ts";
import { scanAgentEnd } from "./background.ts";
import { etaReport, scanToolSpans } from "./clocks.ts";
import { agentLabelId, noSidecar } from "./agents.ts";

/** The mutable turn readTurns builds up, before it is frozen. */
export interface TurnBuild {
  ts: string;
  text: string;
  fresh: number;
  cw: number;
  cr: number;
  out: number;
  ctx: number;
  n: number;
  usd: [number, number, number, number];
  an: number;
  aids: unknown[];
  t0: number | null;
  t1: number | null;
  parts: [number | null, number][];
  tools: Span[];
  waits: Span[];
  am: number;
  at: number;
  pid: string;
  tidx: number | null;
  la: number;
  lr: number;
  eta: number[];
  dur?: number;
  compact?: boolean;
}

function _newTurn(ts: string, text: string): TurnBuild {
  return { ts, text, fresh: 0, cw: 0, cr: 0, out: 0, ctx: 0, n: 0,
    usd: [0.0, 0.0, 0.0, 0.0], an: 0, aids: [], t0: tsEpoch(ts), t1: null,
    parts: [], tools: [], waits: [], am: 0.0, at: 0.0, pid: "", tidx: null,
    la: 0, lr: 0, eta: [] };
}

/** Bill one record to a turn: the four dollar sums, and one part. */
function _addUsd(cur: TurnBuild, epoch: number | null, model: unknown,
  fresh: number, cw: number, cr: number, out: number): void {
  const d = _usd(model, fresh, cw, cr, out);
  for (let i = 0; i < 4; i++) cur.usd[i] += d[i];
  cur.parts.push([epoch, 0 + d[0] + d[1] + d[2] + d[3]]);
}

/** File every agent record under a turn of the main transcript.
 *
 * By promptId where a main record carried it — the turn that spawned the
 * agent, or resumed it, whenever it finished.  By stamp only where no main
 * record carries the id: the last NON-COMPACTION turn open at that moment,
 * so agent spend never prints on the 🤏 row.  Dropped where no turn
 * precedes the record.  Into the turn: the token sums, the dollar sums, a
 * part and agentCalls — not `n`, not `ctx`, not `t1`.
 *
 * EXCEPT when the record is NEW and its turn is not the one the next Stop
 * will report: it would be counted in the totals and printed on no row.
 * Those records go into a turn of their own instead, one per agent file,
 * returned here by path for readTurns to freeze — once the agent has
 * FINISHED, by `ends`; until then they stay on their spawning turn and go
 * into `held`.  "New" is exact with `offsets`, the byte counts the last
 * Stop stored; without them, a record stamped after the last Stop
 * record. */
function _foldAgents(turns: TurnBuild[],
  byPid: ReadonlyMap<unknown, TurnBuild>, agents: readonly AgentRec[],
  lastStop: number | null = null,
  offsets: ReadonlyMap<string, number> | null = null,
  ends: ReadonlyMap<string, number> | null = null,
  held: Map<string, number> | null = null): Map<string, TurnBuild> {
  const late = new Map<string, TurnBuild>();
  if (agents.length === 0 || turns.length === 0) return late;
  const stamped = turns.filter((t) => t.t0 !== null && !pyTruthy(t.compact));
  // The turn the 🎤 row will be about: the same selection _withShares
  // makes.  `n` is main-thread calls, so folding agents in
  // cannot move it.
  let prompt: TurnBuild | null = null;
  for (const t of turns) if (t.n && !pyTruthy(t.compact)) prompt = t;
  for (const a of agents) {
    let cur = pyTruthy(a.prompt_id) ? byPid.get(a.prompt_id) ?? null : null;
    if (cur === null) {
      for (let i = stamped.length - 1; i >= 0; i--) {
        if (a.epoch === null || stamped[i].t0! <= a.epoch) {
          cur = stamped[i];
          break;
        }
      }
      if (cur === null) continue;
    }
    if (prompt !== null && cur !== prompt) {
      const isNew = offsets !== null
        ? a.offset > (offsets.get(a.path) ?? 0)
        : lastStop === null || (a.epoch !== null && a.epoch > lastStop);
      if (isNew && !_endedAfter(a, ends)) {
        // Still running: its 🤖 row waits for its end, and the record stays
        // on its spawning turn for the totals until then.  `held` keeps
        // publishAgentOffsets from marking it reported.
        if (held !== null && a.offset < (held.get(a.path) ?? a.offset + 1)) {
          held.set(a.path, a.offset);
        }
      } else if (isNew) {
        if (!late.has(a.path)) {
          late.set(a.path, _newTurn(_stampUtc(a.epoch), "agents (other)"));
        }
        cur = late.get(a.path)!;
      }
    }
    cur.fresh += a.fresh;
    cur.cw += a.cache_write;
    cur.cr += a.cache_read;
    cur.out += a.out;
    cur.an += 1;
    cur.aids.push(a.request_id);
    cur.am += a.model_s;
    cur.at += a.tool_s;
    cur.la += a.lines_added;
    cur.lr += a.lines_removed;
    _addUsd(cur, a.epoch, a.model, a.fresh, a.cache_write, a.cache_read,
      a.out);
  }
  return late;
}

/** Has the agent that billed `a` finished since, by `ends`?  An agent file
 * is named `agent-<id>.jsonl`; a record with no stamp counts as before any
 * end. */
function _endedAfter(a: AgentRec,
  ends: ReadonlyMap<string, number> | null): boolean {
  const end = ends?.get(agentLabelId(a.path));
  return end !== undefined && (a.epoch === null || a.epoch <= end);
}

/** Segment the transcript into prompts, with each turn's billed usage.
 *
 * `ctx` is LAST-WRITE-WINS within a turn and is the MAIN THREAD's — an
 * instantaneous reading of how big the window is, not a sum of anything.
 * Agent usage never touches it.  Every agent record is folded into the turn
 * whose promptId it carries, or the turn open at its stamp; its tokens and
 * dollars go into the same sums and its cost into `parts`, but its stamp
 * does NOT move the turn's end.  Assistant records before the first
 * recognised prompt are dropped: there is no turn to attribute them to.
 *
 * The pure core: `agentsOf` gives the agent records, handed the set of
 * request ids the main thread billed so the two dedupe together; `offsets`
 * is what agentOffsets read; `label` names a late agent turn's file.  A
 * fold of every record, finished: see foldTurns and turnsFinish. */
export function turnsOf(records: readonly Rec[],
  agentsOf: (seen: Set<unknown>) => readonly AgentRec[],
  offsets: ReadonlyMap<string, number> | null = null,
  held: Map<string, number> | null = null,
  label: (path: string) => [string, string] = noSidecar): Turn[] {
  return turnsFinish(foldTurnsAll(records), agentsOf, offsets, held, label);
}

/** What turnsOf carries from one record of the main transcript to the
 * next: the turns as built so far, the last of them the one open.  Every
 * turn but the open one is final.  foldTurns adds a record, and
 * turnsFinish files the agents' records under a copy of the turns, so the
 * fold can go on. */
export interface TurnsFold {
  turns: TurnBuild[];
  /** Turns that a Stop hook has already run past. */
  settled: number;
  /** The request ids billed, first wins, which the agents dedupe
   * against. */
  seen: Set<unknown>;
  /** Each promptId, with the index in `turns` of the turn it files under. */
  byPid: Map<unknown, number>;
  lastStop: number | null;
  pending: Pending;
  ends: Map<string, number>;
  /** The tool-use ids diffLines has counted. */
  wrote: Set<string>;
  /** turnOpens's. */
  gate: TurnGate;
}

export function newTurnsFold(): TurnsFold {
  return { turns: [], settled: 0, seen: new Set(), byPid: new Map(),
    lastStop: null, pending: new Map(), ends: new Map(), wrote: new Set(),
    gate: newTurnGate() };
}

/** `records` folded into `f`, a fresh fold by default. */
export function foldTurnsAll(records: readonly Rec[],
  f: TurnsFold = newTurnsFold()): TurnsFold {
  for (const r of records) foldTurns(f, r);
  return f;
}

/** A copy of `f` that folding on leaves `f` as it was. */
function copyTurnsFold(f: TurnsFold): TurnsFold {
  return { turns: f.turns.map((t) => ({ ...turnCopy(t),
    tools: t.tools.slice(), waits: t.waits.slice(), eta: t.eta.slice() })),
    settled: f.settled, seen: new Set(f.seen), byPid: new Map(f.byPid),
    lastStop: f.lastStop, pending: new Map(f.pending),
    ends: new Map(f.ends), wrote: new Set(f.wrote),
    gate: [f.gate[0], f.gate[1], f.gate[2], f.gate[3]] };
}

/** `f` with `tail` folded in, on a copy where there is a tail; see
 * transcriptFoldWith. */
export function turnsFoldWith(f: TurnsFold, tail: readonly Rec[]):
  TurnsFold {
  return tail.length ? foldTurnsAll(tail, copyTurnsFold(f)) : f;
}

/** Fold one record of the main transcript into `f`. */
export function foldTurns(f: TurnsFold, r: Rec): void {
  const turns = f.turns;
  let cur: TurnBuild | null = turns.length ? turns[turns.length - 1] : null;
  scanAgentEnd(r, f.ends);
  // What the record's tool result wrote, onto the turn it is filed under
  // below: the main thread's 💾, turn by turn.
  const [added, removed] = diffLines(r, f.wrote);
  // Every tool call, onto the turn open when its RESULT arrives: the scan
  // transcriptOf makes for the status line's 🔧, so the two readouts
  // count the same calls by the same rule.  A record before the first
  // prompt is still scanned, and its own spans go nowhere.
  scanToolSpans(r, f.pending, cur ? cur.tools : [], cur ? cur.waits : []);
  const pid = pyGet(r, "promptId");
  const opened = turnOpens(r, f.gate);
  const text = opened === null ? null : openerLabel(r, opened);
  if (text !== null) {
    // A queued message can be recorded BOTH ways — once typed, once
    // delivered.  The earlier of the two has no records under it yet, so
    // replacing it in place keeps one turn, with the later timestamp.
    if (cur !== null && cur.n === 0 && cur.t1 === null &&
      cur.text === text) {
      cur.ts = pyOr(pyGet(r, "timestamp"), cur.ts) as string;
      cur.t0 = tsEpoch(pyOr(pyGet(r, "timestamp"), ""));
    } else {
      cur = _newTurn(printableText(pyOr(pyGet(r, "timestamp"), "")), text);
      turns.push(cur);
    }
    _stampTurnId(cur, r);
    cur.la += added;
    cur.lr += removed;
    if (pyTruthy(pid)) f.byPid.set(pid, turns.length - 1);
    return;
  }
  // Every user record of a turn carries the turn's promptId, so the index
  // is built from all of them, not from the opener alone.
  if (pyTruthy(pid) && cur !== null && !pyTruthy(cur.compact)) {
    if (!f.byPid.has(pid)) f.byPid.set(pid, turns.length - 1);
    _stampTurnId(cur, r);
  }
  if (cur !== null) {
    cur.la += added;
    cur.lr += removed;
    // The last ETA the main thread reported in the turn, read as liveEta
    // reads one, and here before the dedupe below can skip the record
    // that carries it.
    if (pyGet(r, "isSidechain") !== true) {
      const report = etaReport([r]);
      if (report.length) cur.eta = report;
    }
  }
  if (pyGet(r, "subtype") === "compact_boundary") {
    // A compaction leaves NO usage record anywhere; its boundary record's
    // preTokens is what was fed to the summariser, charged at the
    // cache-read rate, and its durationMs how long it took.  An AUTO
    // compaction lands inside whatever turn was running, so it gets a
    // turn of its own unless the one open is the /compact that asked for
    // it.
    const md = pyOr(pyGet(r, "compactMetadata"), {});
    if (cur === null || cur.n || stripSpace(cur.text) !== "/compact") {
      cur = _newTurn(printableText(pyOr(pyGet(r, "timestamp"), "")),
        `/compact (${printableText(pyOr(pyGet(md, "trigger"), "auto"))})`);
      turns.push(cur);
    }
    cur.cr = num0(pyGet(md, "preTokens"));
    cur.usd[2] = cur.cr * P_CR;
    cur.n = 1;
    cur.dur = num0(pyGet(md, "durationMs")) / 1000.0;
    cur.compact = true;
  } else if (pyGet(r, "subtype") === "stop_hook_summary" &&
    !pyTruthy(pyGet(r, "isSidechain"))) {
    f.lastStop = pyOr(tsEpoch(pyOr(pyGet(r, "timestamp"), "")), f.lastStop);
    // The transcript's own record that a Stop hook RAN: the only mark in
    // the file of where a previous cost line drew its window.
    f.settled = turns.length;
  } else if (pyTruthy(pyGet(r, "isCompactSummary")) && cur !== null &&
    pyTruthy(cur.compact)) {
    // What the summariser WROTE, estimated from the text: the only
    // estimate on either row.
    const c = pyDig(r, "message", "content");
    if (typeof c === "string") {
      cur.out = summaryTokens(c);
      cur.usd[1] = cur.out * P_OUT;
    }
  } else if (pyGet(r, "type") === "assistant" &&
    pyTruthy(pyDig(r, "message", "usage"))) {
    const k = pyOr(pyGet(r, "requestId"), pyDig(r, "message", "id")) ?? null;
    if (f.seen.has(k) || cur === null) return;
    f.seen.add(k);
    const u = pyDig(r, "message", "usage");
    const fr = numGet(u, "input_tokens");
    const cw = numGet(u, "cache_creation_input_tokens");
    const cr = numGet(u, "cache_read_input_tokens");
    const o = numGet(u, "output_tokens");
    cur.fresh += fr;
    cur.cw += cw;
    cur.cr += cr;
    cur.out += o;
    cur.n += 1;
    // Priced here, per record, at the record's own model: `parts` carries
    // the same figure, so the parts total the whole EXACTLY.
    _addUsd(cur, tsEpoch(pyOr(pyGet(r, "timestamp"), "")),
      pyDig(r, "message", "model") ?? null, fr, cw, cr, o);
    if (!pyTruthy(pyGet(r, "isSidechain"))) {
      // LAST-WRITE-WINS, but only over readings that exist: an
      // interrupted request is written with every usage field zero.
      const c = fr + cw + cr;
      if (c) cur.ctx = c;
    }
  }
  // Every stamped record of the ANSWER moves the turn's end, not just the
  // billed ones; isWork keeps the user's own time out of it.
  if (cur !== null && isWork(r)) {
    const t = tsEpoch(pyOr(pyGet(r, "timestamp"), ""));
    if (t !== null) cur.t1 = t;
  }
}

/** A turn as the fold built it, with its own copies of what _foldAgents
 * adds to, so the agents a finish files under it never reach the fold. */
function turnCopy(t: TurnBuild): TurnBuild {
  return { ...t, usd: [t.usd[0], t.usd[1], t.usd[2], t.usd[3]],
    parts: t.parts.slice(), aids: t.aids.slice() };
}

/** turnsOf's turns off a fold, with what is only known at render: the
 * agents' records (`agentsOf`, handed a copy of the requests the main
 * thread billed), the Stop hook's `offsets`, `held` and `label`.  `f` is
 * left as it was: the agents are filed under copies of its turns, after
 * every main record, as the whole fold files them. */
export function turnsFinish(f: TurnsFold,
  agentsOf: (seen: Set<unknown>) => readonly AgentRec[],
  offsets: ReadonlyMap<string, number> | null = null,
  held: Map<string, number> | null = null,
  label: (path: string) => [string, string] = noSidecar): Turn[] {
  const turns = f.turns.map(turnCopy);
  const byPid = new Map<unknown, TurnBuild>();
  for (const [pid, i] of f.byPid) byPid.set(pid, turns[i]);
  const settled = f.settled;
  const late = _foldAgents(turns, byPid, agentsOf(new Set(f.seen)),
    f.lastStop, offsets, f.ends, held);

  // Context growth per turn.  The first turn gets null rather than its own
  // absolute size, and `prev` SKIPS a turn that carries no reading, so the
  // prompt after a /compact reports the drop across it.
  const out: Turn[] = [];
  let prev: TurnBuild | null = null;
  for (const t of turns) {
    const dctx = prev !== null && t.ctx ? t.ctx - prev.ctx : null;
    // A compaction's time is its durationMs, the summariser's, which runs
    // no tool.
    const [tool_s, blocked_s] = pyTruthy(t.compact) ? [0.0, 0.0]
      : turnClock(t.tools, t.waits, t.t0, t.t1);
    out.push(turn({
      ts: t.ts, text: t.text, fresh: t.fresh, cache_write: t.cw,
      cache_read: t.cr, out: t.out, ctx: t.ctx, calls: t.n, dctx,
      usd_in: t.usd[0], usd_out: t.usd[1], usd_cr: t.usd[2], usd_cw: t.usd[3],
      compact: pyTruthy(t.compact), reported: out.length < settled,
      parts: [...t.parts], agent_calls: t.an, agent_ids: [...t.aids],
      dur_s: pyTruthy(t.dur) ? t.dur!
        : pyTruthy(t.t0) && pyTruthy(t.t1) && t.t1! > t.t0! ? t.t1! - t.t0!
        : 0.0,
      tool_s, blocked_s, agent_model_s: t.am, agent_tool_s: t.at,
      prompt_id: pyTruthy(t.compact) ? "" : t.pid,
      turn_index: pyTruthy(t.compact) ? null : t.tidx,
      lines_added: t.la, lines_removed: t.lr, eta: t.eta,
    }));
    if (t.ctx) prev = t;
  }
  if (late.size) {
    for (const [path, t] of late) out.push(lateAgentTurn(t, path, label));
    out.sort((a, b) => cmpStr(a.ts, b.ts));
  }
  return out;
}

/** Freeze the synthetic turn _foldAgents built for late agent records.
 *
 * `calls` is 0 and `agent` is set, which between them keep it out of every
 * "the prompt to report" selection and out of the settle wait; `ctx` is 0
 * so the Δctx walk steps over it; `reported` is false because the records
 * in it are, by construction, ones no Stop has seen. */
function lateAgentTurn(t: TurnBuild, path = "",
  label: (path: string) => [string, string] = noSidecar): Turn {
  const [agent_id, agent_name] = label(path);
  return turn({
    ts: t.ts, text: t.text, fresh: t.fresh, cache_write: t.cw,
    cache_read: t.cr, out: t.out, ctx: 0, calls: 0, dur_s: 0.0, dctx: null,
    usd_in: t.usd[0], usd_out: t.usd[1], usd_cr: t.usd[2], usd_cw: t.usd[3],
    parts: [...t.parts], agent_calls: t.an, agent_ids: [...t.aids],
    agent: true, agent_model_s: t.am, agent_tool_s: t.at,
    lines_added: t.la, lines_removed: t.lr, agent_id, agent_name,
  });
}

/** The turn opened last, whether or not it has called yet: what the
 * redesign's running 🎤 row draws, so a fresh turn reads zeros rather than
 * the turn before.  Neither a compaction nor a late agent turn is a
 * prompt; null for a transcript with none. */
export function openTurn(turns: readonly Turn[]): Turn | null {
  for (let i = turns.length - 1; i >= 0; i--) {
    if (!turns[i].compact && !turns[i].agent) return turns[i];
  }
  return null;
}
