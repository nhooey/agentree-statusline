// A typed /compact's receipt: its own record found after its boundary
// (compactCommand), and its row (compactRow).
import { test } from "node:test";
import assert from "node:assert/strict";
import { compactCommand, compactRow, rowLines } from "../src/receipt.ts";
import { settings } from "../src/formatting.ts";
import { E_IDLE, E_PHASE_DONE, E_ROW_COMPACT } from "../src/spec.ts";

const AT = "2026-11-18T20:46:09.997Z";
const boundary = (timestamp = AT, durationMs?: number) => ({ type: "system",
  subtype: "compact_boundary", timestamp,
  compactMetadata: { trigger: "manual", preTokens: 61215,
    ...durationMs === undefined ? {} : { durationMs } } });
const summary = { type: "user", userType: "external", isCompactSummary: true,
  message: { content: "This session is being continued." } };
const caveat = { type: "user", userType: "external", isMeta: true,
  message: { content: "<local-command-caveat>Caveat</local-command-caveat>" } };
const command = (uuid = "fb9cf488") => ({ type: "user", userType: "external",
  uuid, message: { content: "<command-name>/compact</command-name>\n" +
    "            <command-message>compact</command-message>\n" +
    "            <command-args></command-args>" } });
const typed = { type: "user", userType: "external", promptSource: "typed",
  message: { content: "Go on." } };
const said = { type: "assistant", message: { content: "Ok." } };

test("the /compact's own record after its boundary gives its uuid, the " +
  "boundary its tokens and duration, and the summary its estimate", () => {
  // "This session is being continued.", 32 characters: 8 tokens at
  // SUMMARY_CPT's 4.
  assert.deepEqual(compactCommand([typed, said, boundary(AT, 12105), summary,
    caveat, command()], AT),
  { uuid: "fb9cf488", preTokens: 61215, outTokens: 8, durationMs: 12105 });
  // A boundary that gives no duration gives none, and no summary none.
  assert.deepEqual(compactCommand([boundary(), command("c1")], AT),
    { uuid: "c1", preTokens: 61215, outTokens: 0, durationMs: null });
  // Of two summaries, the last, as the fold keeps: 40 characters, 10.
  const longer = { ...summary,
    message: { content: "x".repeat(40) } };
  assert.equal((compactCommand([boundary(), summary, longer, command()],
    AT) as { outTokens: number }).outTokens, 10);
});

test("records that end before the record are waiting for it", () => {
  assert.equal(compactCommand([boundary(), summary, caveat], AT), "waiting");
});

test("an answer, a prompt or another boundary first gives none", () => {
  for (const first of [said, typed, boundary("2026-11-18T21:00:00.000Z")]) {
    assert.equal(compactCommand([boundary(), summary, first, command()], AT),
      "none");
  }
});

test("a boundary of another stamp, or none, is absent", () => {
  assert.equal(compactCommand([boundary("2026-11-18T21:00:00.000Z"),
    command()], AT), "absent");
  assert.equal(compactCommand([], AT), "absent");
});

test("the /compact receipt is one dim row: 🤏 🏁 its label, ~💰, 🧩 and ⌛",
  () => {
    const st = settings({}, true, false, 2);
    const row = compactRow(st, { label: "/compact (manual)",
      preTokens: 366000, outTokens: 4000, secs: 12.105 });
    assert.equal(row.scope, "turn");
    const lines = rowLines(st, row, 150, [], 2);
    assert.equal(lines.length, 1);
    const text = lines[0].map((s) => s.text).join("");
    assert.ok(text.startsWith("  " + E_ROW_COMPACT + " " + E_PHASE_DONE +
      " /compact (manual)"), text);
    // $0.183 read at the cache-read rate and $0.10 written at the output
    // rate, an estimate.
    assert.match(text, /~0\.3/u);
    assert.match(text, /▴ 37k/u);
    assert.match(text, /▾ +4k/u);
    assert.ok(text.includes(E_IDLE + " 12s"), text);
    assert.ok(lines[0].every((s) => s.dim));
    // Hidden with the turn scope.
    assert.deepEqual(rowLines(st, row, 150, ["turn"], 2), []);
  });
