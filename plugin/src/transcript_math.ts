// Harness-neutral transcript records, time-span unions, ETA parsing and
// model-price helpers shared by Claude Code and Antigravity readers.
//
// Pure: takes plain values and returns plain values, with no I/O, clock or
// environment reads.

import { E_ETA_INF, E_ETA_REPORT, E_FOLD } from "./spec.ts";
import { isDict, pyOr, pyTruthy } from "./py.ts";
import {
  asciiDigits, daysIn, firstMax, firstMin, printableText,
} from "./exact.ts";
import { NO_LIMITS } from "./claude_sources.ts";
import type { Limits } from "./claude_sources.ts";

export { NO_LIMITS };
export type { Limits };

/** A parsed JSON object, the shape every transcript line is read as. */
export type Rec = { readonly [k: string]: unknown };

/** Lexicographic order over number tuples. */
export function cmpTuple(a: readonly number[], b: readonly number[]): number {
  const limit = Math.min(a.length, b.length);
  const diffIdx = Array.from({ length: limit }, (_, i) => i)
    .find((i) => a[i] !== b[i]);
  if (diffIdx !== undefined) {
    return (a[diffIdx] as number) < (b[diffIdx] as number) ? -1 : 1;
  }
  return a.length - b.length;
}

// Billing weights relative to a fresh input token.
export const W_CACHE_WRITE = 2.0;
export const W_CACHE_READ = 0.1;

// Opus 5 list price, USD per token, of output and of a cache read.
export const P_OUT = 25e-6;
export const P_CR = 0.5e-6;

export type Prices = readonly [number, number, number, number];

export const MODEL_PRICE: readonly (readonly [string, Prices])[] = [
  ["opus", [5e-6, 25e-6, 0.5e-6, 10e-6]],
  ["fable-5-1", [10e-6, 50e-6, 0.25e-6, 20e-6]],
  ["fable", [10e-6, 50e-6, 1e-6, 20e-6]],
  ["sonnet-5", [2e-6, 10e-6, 0.2e-6, 4e-6]],
  ["sonnet", [3e-6, 15e-6, 0.3e-6, 6e-6]],
  ["haiku", [1e-6, 5e-6, 0.1e-6, 2e-6]],
];

/** Value equality over records, arrays and primitives. */
export function recordEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a === "number" && typeof b === "number") return a === b;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((x, i) => recordEqual(x, b[i]));
  }
  if (isDict(a) && isDict(b)) {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    return ka.length === kb.length &&
      ka.every((k) => Object.hasOwn(b, k) && recordEqual(a[k], b[k]));
  }
  return false;
}

/** The status-line JSON, reduced to what is actually read. */
export interface Payload {
  readonly current_dir: string;
  readonly project_dir: string;
  readonly model: string;
  readonly model_id: string;
  readonly ctx_window: string;
  readonly transcript: string;
  readonly cost_usd: string;
  readonly lines_added: string;
  readonly lines_removed: string;
  readonly output_style: string;
  readonly effort: string;
  readonly session_id: string;
  readonly rl_session_pct: string;
  readonly rl_session_reset: string;
  readonly rl_weekly_pct: string;
  readonly rl_weekly_reset: string;
  readonly pr_number: string;
}

export type AgentEta = readonly [number | null, number | null, string?];

/** What one pass over the transcript yields for the status line. */
export interface Transcript {
  readonly tok_up: number | null;
  readonly tok_down: number;
  readonly cache_pct: number;
  readonly ctx_tokens: number;
  readonly user_ts: string;
  readonly user_text: string;
  readonly asst_ts: string;
  readonly asst_text: string;
  readonly busy_s: number;
  readonly start_s: number;
  readonly tool_s: number;
  readonly blocked_s: number;
  readonly turn_s: number;
  readonly eta: readonly number[];
  readonly agent_etas: readonly AgentEta[];
  readonly queued: number;
  readonly compactions: number;
  readonly ctx_est: boolean;
  readonly shells: number;
  readonly monitors: number;
  readonly tool_at: number;
  readonly wait_at: number;
  readonly idle_at: number;
  readonly last_seen: number;
  readonly own_tok_up: number | null;
  readonly own_tok_down: number;
  readonly own_cache_pct: number;
  readonly own_usd: number;
  readonly own_parts: readonly (readonly [number | null, number])[];
  readonly own_est: boolean;
  readonly lines_added: number;
  readonly lines_removed: number;
  readonly prompt_id: string;
  readonly turn_index: number | null;
  readonly session_name: string;
  readonly session_color: string;
}

type TranscriptFirst = "tok_up" | "tok_down" | "cache_pct" | "ctx_tokens" |
  "user_ts" | "user_text" | "asst_ts" | "asst_text" | "busy_s" | "start_s";

export function transcript(
  t: Pick<Transcript, TranscriptFirst> & Partial<Transcript>): Transcript {
  return {
    tool_s: 0.0, blocked_s: 0.0, turn_s: 0.0, eta: [], agent_etas: [],
    queued: 0, compactions: 0, ctx_est: false, shells: 0, monitors: 0,
    tool_at: 0.0, wait_at: 0.0, idle_at: 0.0, last_seen: 0.0,
    own_tok_up: null, own_tok_down: 0, own_cache_pct: -1, own_usd: 0.0,
    own_parts: [], own_est: false,
    lines_added: 0, lines_removed: 0, prompt_id: "", turn_index: null,
    session_name: "", session_color: "", ...t,
  };
}

export const EMPTY_TRANSCRIPT: Transcript = transcript({
  tok_up: null, tok_down: 0, cache_pct: -1, ctx_tokens: 0, user_ts: "",
  user_text: "", asst_ts: "", asst_text: "", busy_s: 0.0, start_s: 0.0,
});

/** What a thread is doing and when it entered that state (null where an
 * agent's pending call or transcript carries no stamp): waiting on a
 * WAITING_TOOLS call, running another tool, idle on the main thread,
 * answering, or none (an offline read, or an agent with no transcript). */
export type ThreadMode =
  | { readonly kind: "wait"; readonly since: number | null }
  | { readonly kind: "tool"; readonly since: number | null }
  | { readonly kind: "idle"; readonly since: number }
  | { readonly kind: "work"; readonly since: number | null }
  | { readonly kind: "none" };

/** What the main thread is doing from `tr`: a wait ranks before a tool
 * call, as on subagents, then idle, then answering, else none. */
export function threadMode(tr: Transcript): ThreadMode {
  if (tr.wait_at) return { kind: "wait", since: tr.wait_at };
  if (tr.tool_at) return { kind: "tool", since: tr.tool_at };
  if (tr.idle_at) return { kind: "idle", since: tr.idle_at };
  if (tr.last_seen) return { kind: "work", since: tr.last_seen };
  return { kind: "none" };
}

export interface Git {
  readonly in_git: boolean;
  readonly branch: string;
  readonly dirty: boolean;
  readonly toplevel: string;
  readonly main_root: string;
  readonly is_worktree: boolean;
}

export const NO_GIT: Git = {
  in_git: false, branch: "", dirty: false, toplevel: "", main_root: "",
  is_worktree: false,
};

export interface CacheShares {
  readonly turn_read: number | null;
  readonly turn_write: number | null;
  readonly sess_read: number | null;
  readonly sess_write: number | null;
}

export function cacheShares(c: Partial<CacheShares> = {}): CacheShares {
  return {
    turn_read: null, turn_write: null, sess_read: null, sess_write: null, ...c,
  };
}

export const NO_CACHE_SHARES: CacheShares = cacheShares();

export interface Turn {
  readonly ts: string;
  readonly text: string;
  readonly fresh: number;
  readonly cache_write: number;
  readonly cache_read: number;
  readonly out: number;
  readonly ctx: number;
  readonly calls: number;
  readonly dur_s: number;
  readonly dctx: number | null;
  readonly usd_in: number;
  readonly usd_out: number;
  readonly usd_cr: number;
  readonly usd_cw: number;
  readonly compact: boolean;
  readonly reported: boolean;
  readonly parts: readonly (readonly [number | null, number])[];
  readonly agent_calls: number;
  readonly agent_ids: readonly unknown[];
  readonly agent: boolean;
  readonly tool_s: number;
  readonly blocked_s: number;
  readonly agent_model_s: number;
  readonly agent_tool_s: number;
  readonly agent_id: string;
  readonly agent_name: string;
  readonly prompt_id: string;
  readonly turn_index: number | null;
  readonly lines_added: number;
  readonly lines_removed: number;
  readonly eta: readonly number[];
}

type TurnFirst = "ts" | "text" | "fresh" | "cache_write" | "cache_read" |
  "out" | "ctx" | "calls" | "dur_s" | "dctx" | "usd_in" | "usd_out" |
  "usd_cr" | "usd_cw";

export function turn(t: Pick<Turn, TurnFirst> & Partial<Turn>): Turn {
  return {
    compact: false, reported: false, parts: [], agent_calls: 0, agent_ids: [],
    agent: false, tool_s: 0.0, blocked_s: 0.0, agent_model_s: 0.0,
    agent_tool_s: 0.0, agent_id: "", agent_name: "", prompt_id: "",
    turn_index: null, lines_added: 0, lines_removed: 0, eta: [], ...t,
  };
}

export interface AgentRec {
  readonly epoch: number | null;
  readonly ms: number | null;
  readonly prompt_id: unknown;
  readonly model: unknown;
  readonly fresh: number;
  readonly cache_write: number;
  readonly cache_read: number;
  readonly out: number;
  readonly request_id: unknown;
  readonly path: string;
  readonly offset: number;
  readonly model_s: number;
  readonly tool_s: number;
  readonly lines_added: number;
  readonly lines_removed: number;
}

export type BgKind = "bash" | "monitor";

export type BgTask = {
  readonly id: string;
  readonly kind: string;
  readonly label: string;
  readonly start: number | null;
  readonly command?: string;
  readonly output?: string;
  readonly end?: number;
  readonly exit?: number;
  readonly last?: string;
};

export const BG_ENDED_KEEP = 8;
export const BG_LABEL_MAX = 120;
export const BG_COMMAND_MAX = 300;
export const BG_COMMAND_HEAD = 200;
export const BG_NEWLINE = " ⏎ ";

/** The four prices of a model against `table` (defaulting to MODEL_PRICE). */
export function priceForModel(
  model: unknown,
  table: readonly (readonly [string, Prices])[] = MODEL_PRICE,
): Prices {
  const m = printableText(pyOr(model, "")).toLowerCase();
  const match = table.find(([key]) => m.includes(key));
  return match ? match[1] : table[0][1];
}

/** One record's bill, split four ways, at its own model's rates. */
export function usdForTokens(
  model: unknown,
  fresh: number,
  cw: number,
  cr: number,
  out: number,
  table: readonly (readonly [string, Prices])[] = MODEL_PRICE,
): Prices {
  const [pi, po, pr, pw] = priceForModel(model, table);
  return [fresh * pi, out * po, cr * pr, cw * pw];
}

export const EAW_TEXT_PRES: readonly (readonly [number, number])[] = [
  [126976, 126979], [126981, 127182], [127184, 127373], [127375, 127376],
  [127387, 127487], [127491, 127503], [127548, 127551], [127561, 127567],
  [127570, 127583], [127590, 127743], [127777, 127788], [127798, 127798],
  [127869, 127869], [127892, 127903], [127947, 127950], [127956, 127967],
  [127985, 127987], [127989, 127991], [128063, 128063], [128065, 128065],
  [128253, 128254], [128318, 128330], [128335, 128335], [128360, 128377],
  [128379, 128404], [128407, 128419], [128421, 128506], [128592, 128639],
  [128710, 128715], [128717, 128719], [128723, 128724], [128728, 128731],
  [128736, 128746], [128749, 128755], [128765, 128991], [129004, 129007],
  [129009, 129291], [129339, 129339], [129350, 129350], [129536, 129647],
  [129661, 129663], [129673, 129679], [129726, 129726], [129734, 129741],
  [129756, 129759], [129769, 129775], [129785, 130047],
];

export function _textPres(cp: number): boolean {
  const hit = EAW_TEXT_PRES.find(([, hi]) => cp <= hi);
  return hit !== undefined && cp >= hit[0];
}

export function squash(s: string, fold: string = E_FOLD): string {
  const escaped = Array.from(s, (ch) => {
    const cp = ch.codePointAt(0)!;
    return (cp >= 8592 && cp <= 11263) || (cp >= 65024 && cp <= 65039) ||
      _textPres(cp)
      ? "<" + cp.toString(16).toUpperCase() + ">"
      : ch;
  }).join("");
  return escaped.replaceAll("\n", fold).replaceAll("\t", " ")
    .replace(/ +/g, " ");
}

const STRPTIME = new RegExp(
  "^(\\p{Nd}\\p{Nd}\\p{Nd}\\p{Nd})-(1[0-2]|0[1-9]|[1-9])" +
  "-(3[01]|[12]\\p{Nd}|0[1-9]|[1-9]| [1-9])" +
  "T(2[0-3]|[0-1]\\p{Nd}|\\p{Nd}):([0-5]\\p{Nd}|\\p{Nd})" +
  ":(6[0-1]|[0-5]\\p{Nd}|\\p{Nd})", "iu");

function utcEpoch(
  y: number,
  mo: number,
  d: number,
  h: number,
  mi: number,
  s: number,
): number {
  const t = new Date(0);
  t.setUTCFullYear(y, mo - 1, d);
  t.setUTCHours(h, mi, s, 0);
  return t.getTime() / 1000;
}

export function tsEpoch(ts: unknown): number | null {
  if (!pyTruthy(ts) || typeof ts !== "string") return null;
  const s = ts.split(".")[0].replace(/Z+$/, "");
  const m = STRPTIME.exec(s);
  if (!m || m[0].length !== s.length) return null;
  const [y, mo, d, h, mi, sec] = m.slice(1).map(
    (g) => parseInt(asciiDigits(g.trim()), 10));
  if (y < 1 || d > daysIn(y, mo) || sec > 59) return null;
  return utcEpoch(y, mo, d, h, mi, sec);
}

export function tsEpochMs(ts: unknown): number | null {
  const s = tsEpoch(ts);
  if (s === null) return null;
  const frac = String(ts).split(".")[1]?.replace(/Z+$/, "") ?? "";
  const digits = frac.length > 0 && [...frac].every((c) => c >= "0" && c <= "9");
  return s * 1000 + (digits ? Number("0." + frac) * 1000 : 0);
}

export function _stampUtc(epoch: number | null): string {
  if (epoch === null) return "";
  const s = Math.floor(Math.round(epoch * 1e6) / 1e6);
  const t = new Date(s * 1000);
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${p(t.getUTCFullYear(), 4)}-${p(t.getUTCMonth() + 1)}-` +
    `${p(t.getUTCDate())}T${p(t.getUTCHours())}:${p(t.getUTCMinutes())}:` +
    `${p(t.getUTCSeconds())}.000Z`;
}

export type Span = readonly [number, number];
export type Pending = Map<string, readonly [number, string]>;

export function unionSeconds(spans: readonly Span[]): number {
  const sorted = spans.filter((s) => s[1] > s[0]).slice().sort(cmpTuple);
  type Acc = readonly [number, readonly [number, number] | null];
  const [total, cur] = sorted.reduce<Acc>(
    ([acc, open]: Acc, [lo, hi]: Span): Acc => {
      if (open === null) return [acc, [lo, hi]];
      if (lo <= open[1]) return [acc, [open[0], firstMax([open[1], hi])]];
      return [acc + (open[1] - open[0]), [lo, hi]];
    },
    [0.0, null],
  );
  return total + (cur ? cur[1] - cur[0] : 0.0);
}

export function netToolSeconds(
  spans: readonly Span[],
  blocked: readonly Span[],
): number {
  return firstMax([0.0, unionSeconds(spans) - unionSeconds(blocked)]);
}

export function threadClock(
  work: readonly Span[],
  tools: readonly Span[],
  waiting: readonly Span[],
): [number, number, number] {
  return [
    unionSeconds([...work, ...tools]),
    netToolSeconds(tools, waiting),
    unionSeconds(waiting),
  ];
}

export function turnClock(
  tools: readonly Span[],
  waiting: readonly Span[],
  t0: number | null,
  t1: number | null,
): [number, number] {
  if (t0 === null || t1 === null || t1 <= t0) return [0.0, 0.0];
  const clip = (spans: readonly Span[]): Span[] =>
    spans.map(([lo, hi]) => [firstMax([lo, t0]), firstMin([hi, t1])]);
  const tc = clip(tools);
  const wc = clip(waiting);
  return [netToolSeconds(tc, wc), unionSeconds(wc)];
}

export function turnModelS(t: Turn): number {
  return firstMax([0.0, t.dur_s - t.tool_s - t.blocked_s]);
}

export function turnTimes(t: Turn): [number, number] {
  return [turnModelS(t) + t.agent_model_s, t.tool_s + t.agent_tool_s];
}

export const ETA_SKILL = "coding-agent-usage-line-report-eta";
export const ETA_PART = String.raw`\p{Nd}+(?:\.\p{Nd}+)? ?[smh]`;
export const ETA_LINE = new RegExp(
  String.raw`(?<![^\n])[ \t\x60*]*(?:${E_ETA_REPORT}` +
  String.raw`[ \t]*)?skills/${ETA_SKILL}: ETA (${E_ETA_INF}|${ETA_PART}` +
  String.raw`(?:[ \t]*${ETA_PART})*)(?:[ \t]+[—–\-][ \t]` +
  String.raw`[^\n]*?)?[ \t\x60*]*(?![^\n])`, "gu");
export const ETA_SPLIT = /(\p{Nd}+(?:\.\p{Nd}+)?) ?([smh])/gu;
export const ETA_UNIT_S: Readonly<Record<string, number>> =
  { s: 1.0, m: 60.0, h: 3600.0 };

/** Seconds left from the last ETA line in `text`, or null where none matches. */
export function parseEtaSeconds(text: unknown): number | null {
  const hits = [...printableText(pyOr(text, "")).matchAll(ETA_LINE)]
    .map((m) => m[1]);
  if (!hits.length) return null;
  const hit = hits[hits.length - 1];
  if (hit === E_ETA_INF) return Infinity;
  return [...hit.matchAll(ETA_SPLIT)].reduce(
    (sum, [, n, unit]) => sum + parseFloat(asciiDigits(n)) * ETA_UNIT_S[unit],
    0,
  );
}

/** One ETA report: when it was written, in epoch seconds, and the seconds
 * it said were left (Infinity for an ∞ report, 0 for a sign-off). */
export type EtaReport = { readonly at: number; readonly left: number };

/** An EtaReport off `[epoch, seconds left]`, or null for none. */
export function parseEtaReport(eta: unknown): EtaReport | null {
  if (!Array.isArray(eta) || eta.length < 2) return null;
  const at = Number(eta[0]), left = Number(eta[1]);
  return Number.isNaN(at) || Number.isNaN(left) ? null : { at, left };
}

function isEtaArray(
  eta: EtaReport | readonly number[],
): eta is readonly number[] {
  return Array.isArray(eta);
}

/** When an ETA says its run ends: the report's epoch plus the time it said
 * was left.  null only for no report.  A report of zero is the skill's
 * sign-off, and says the run ends at the report. */
export function etaFinish(eta: EtaReport): number;
export function etaFinish(
  eta: EtaReport | readonly number[] | null,
): number | null;
export function etaFinish(
  eta: EtaReport | readonly number[] | null,
): number | null {
  if (eta === null) return null;
  if (!isEtaArray(eta)) return eta.at + eta.left;
  if (eta.length === 0) return null;
  return eta[0] + eta[1];
}

export function etaJson(eta: readonly number[]): (number | null)[] {
  return eta.map((x) => Number.isFinite(x) ? x : null);
}

export function etaOfJson(eta: readonly (number | null)[]): number[] {
  return eta.map((x) => x ?? Infinity);
}
