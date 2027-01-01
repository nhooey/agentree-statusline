// Claude status-line payload decoding, JSONL record parsing, usage deduplication,
// and model-rate pricing helpers.

import { isDict, pyDig, pyGet, pyHas, pyOr, pyTruthy } from "../py.ts";
import { printableText, utf8 } from "../exact.ts";
import { priceForModel, usdForTokens } from "../transcript_math.ts";
import type { Payload, Prices, Rec } from "../transcript_math.ts";

/** A number field read `u.get(k) or 0`. */
export function num0(v: unknown): number {
  return typeof v === "number" && pyTruthy(v) ? v : 0;
}

/** A number field read `u.get(k, 0)`: present and null, which no number
 * can stand for, is read here as 0. */
export function numGet(d: unknown, k: string): number {
  const v = pyGet(d, k);
  return typeof v === "number" ? v : 0;
}

// ════════════════════════════════════════════════════════════════════════════
// Reading the payload.
// ════════════════════════════════════════════════════════════════════════════

/** First present, non-null value among dotted `paths`, else `dflt`.
 *
 * Mirrors jq's `//` chain, including that it short-circuits on null or
 * absent but NOT on a present falsy value like 0 or false. */
export function _first(d: unknown, paths: readonly string[],
  dflt = ""): string {
  for (const p of paths) {
    let cur: unknown = d;
    let ok = true;
    for (const part of p.split(".")) {
      if (pyHas(cur, part)) cur = pyGet(cur, part);
      else {
        ok = false;
        break;
      }
    }
    if (ok && cur !== null && cur !== false) {
      return typeof cur === "string" ? cur : _num(cur);
    }
  }
  return dflt;
}

/** A JSON number the way jq -r prints it: integers without a decimal. */
export function _num(v: unknown): string {
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "number" && Number.isInteger(v)) {
    return BigInt(v).toString();
  }
  return printableText(v);
}

/** Parse the status-line JSON.  A malformed payload yields empty fields
 * rather than an exception: a status line that renders nothing is a worse
 * failure than one that renders a row of blanks. */
export function readPayload(raw: string): Payload {
  let d: unknown;
  try {
    d = JSON.parse(raw);
  } catch {
    d = {};
  }
  if (!isDict(d)) d = {};
  return {
    current_dir: _first(d, ["workspace.current_dir", "cwd"]),
    project_dir: _first(d, ["workspace.project_dir", "cwd"]),
    model: _first(d, ["model.display_name"]),
    model_id: _first(d, ["model.id"]),
    ctx_window: _first(d, ["context_window.context_window_size"]),
    transcript: _first(d, ["transcript_path"]),
    cost_usd: _first(d, ["cost.total_cost_usd"]),
    lines_added: _first(d, ["cost.total_lines_added"], "0"),
    lines_removed: _first(d, ["cost.total_lines_removed"], "0"),
    output_style: _first(d, ["output_style.name"]),
    effort: _first(d, ["effort.level"]),
    session_id: _first(d, ["session_id"]),
    rl_session_pct: _first(d, ["rate_limits.five_hour.used_percentage"]),
    rl_session_reset: _first(d, ["rate_limits.five_hour.resets_at"]),
    rl_weekly_pct: _first(d, ["rate_limits.seven_day.used_percentage"]),
    rl_weekly_reset: _first(d, ["rate_limits.seven_day.resets_at"]),
    // Five alternate locations, first non-null wins.  Claude Code has moved
    // this field before and may again.
    pr_number: _first(d, ["pr.number", "github.pr.number",
      "github.pull_request.number", "github_pr.number",
      "pull_request.number"]),
  };
}

// ════════════════════════════════════════════════════════════════════════════
// Reading the transcript.
// ════════════════════════════════════════════════════════════════════════════

// Decoding with U+FFFD for a bad byte, keeping a leading BOM, which "utf-8"
// (unlike "utf-8-sig") does not strip.
export const DECODE_REPLACE = {
  decode: (b: Uint8Array) => utf8(b, false, true),
};
// Decoding as json.loads(bytes) does: invalid UTF-8 raises, and the line is
// skipped; a leading BOM is taken as "utf-8-sig" and dropped.
export const DECODE_STRICT = {
  decode: (b: Uint8Array) => utf8(b, true),
};
// Decoding as open(encoding="utf-8") does: a bad byte raises, and a BOM is
// kept, for json.load to refuse.
export const DECODE_FATAL_BOM = {
  decode: (b: Uint8Array) => utf8(b, true, true),
};

/** Every line of `data` that parses, in order, as `_records` yields them.
 *
 * Lines split as universal newlines split them, on "\r\n", "\r" and "\n"
 * alike.  A record that is not an object is
 * dropped. */
export function _recordsOf(data: Uint8Array): Rec[] {
  const out: Rec[] = [];
  for (const line of DECODE_REPLACE.decode(data).split(/\r\n|\r|\n/)) {
    if (line === "") continue;
    try {
      const r: unknown = JSON.parse(line);
      if (isDict(r)) out.push(r);
    } catch {
      continue;
    }
  }
  return out;
}

/** Assistant records carrying usage, deduped FIRST-WINS on request id.
 *
 * Two reasons this matters, and the second is the one that gets forgotten:
 *
 *   1. Claude Code writes one JSONL line per content block — thinking,
 *      text, each tool call — and repeats the whole usage object on every
 *      one.  A turn with ten parallel Reads writes twelve lines all claiming
 *      the same cache reads, so summing lines instead of requests inflates
 *      the total about fourfold.
 *   2. A RETRIED request appears again with the same id.  First-wins is
 *      what stops the retry being billed twice; last-wins or no dedupe both
 *      double-count it.
 *
 * Order-preserving, because callers below take the LAST non-sidechain
 * entry and a re-sort would lose track of which request that was. */
export function _dedupeUsage(records: readonly Rec[]): Rec[] {
  const seen = new Set<unknown>();
  const out: Rec[] = [];
  for (const r of records) {
    if (!pyTruthy(pyDig(r, "message", "usage"))) continue;
    const k = pyOr(pyOr(pyGet(r, "requestId"), pyDig(r, "message", "id")),
      "?");
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(r);
  }
  return out;
}

/** One record's bill, split four ways, at its own model's rates. */
export function _usd(model: unknown, fresh: number, cw: number, cr: number,
  out: number): Prices {
  return usdForTokens(model, fresh, cw, cr, out);
}

/** The four prices of a model: the first MODEL_PRICE row whose key is in
 * its lowercased name, else the "opus" ceiling. */
export function _price(model: unknown): Prices {
  return priceForModel(model);
}
