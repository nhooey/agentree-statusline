// A typed /compact's receipt: its own record found after its boundary
// (compactCommand), its row (compactRow), and where that row joins the
// next turn's receipt (receiptJoined).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  COMPACTS_KEEP_S, compactCommand, compactRow, compactsHeld, compactsStale,
  compactsTaken, receiptJoined, rowLines, unwrittenCompactKey,
} from "../../src/receipt.ts";
import { settings } from "../../src/formatting.ts";
import { E_IDLE, E_PHASE_DONE, E_ROW_COMPACT } from "../../src/spec.ts";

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

test("the /compacts' rows join a turn's receipt after its own rows, before " +
  "its blank row and tag line", () => {
  const l = (scope: string, text: string) => ({ scope, text });
  const c1 = l("turn", "🤏 1");
  const c2 = l("turn", "🤏 2");
  assert.deepEqual(receiptJoined([l("session", "🎮"), l("turn", "🎤"),
    l("blank", " "), l("tag", "🔺🔖")], [c1, c2]),
  [l("session", "🎮"), l("turn", "🎤"), c1, c2, l("blank", " "),
    l("tag", "🔺🔖")]);
  // With no tag line, at the end; with none to join, the receipt as it was.
  assert.deepEqual(receiptJoined([l("turn", "🎤")], [c1]),
    [l("turn", "🎤"), c1]);
  assert.deepEqual(receiptJoined([l("turn", "🎤"), l("blank", " "),
    l("tag", "🔺🔖")], []), [l("turn", "🎤"), l("blank", " "),
    l("tag", "🔺🔖")]);
});

const owed = (boundary: string) => ({ boundary, compaction: {
  label: "/compact (manual)", preTokens: 366000, outTokens: 15, secs: null } });

test("the /compacts owed are the whole entries, the rest counted dropped",
  () => {
    const a = owed("2026-11-18T20:00:00.000Z");
    assert.deepEqual(compactsHeld(undefined), { owed: [], dropped: 0 });
    assert.deepEqual(compactsHeld({ owed: [a], saved_at: 1 }),
      { owed: [a], dropped: 0 });
    const bad = [{ boundary: "x" }, { ...a, compaction: { label: 1 } },
      { ...a, compaction: { ...a.compaction, secs: "12" } }, null, 7];
    assert.deepEqual(compactsHeld({ owed: [...bad, a] }),
      { owed: [a], dropped: bad.length });
    // An entry of another shape, as a bare list, holds none.
    assert.deepEqual(compactsHeld([a]), { owed: [], dropped: 1 });
  });

test("the /compacts owed are kept COMPACTS_KEEP_S after they were written",
  () => {
    const now = 1_800_000_000;
    assert.equal(compactsStale({ owed: [], saved_at: now - COMPACTS_KEEP_S },
      now), false);
    assert.equal(compactsStale({ owed: [],
      saved_at: now - COMPACTS_KEEP_S - 1 }, now), true);
    assert.equal(compactsStale({ owed: [] }, now), true);
    assert.equal(compactsStale(null, now), true);
  });

test("a receipt takes the /compacts run before its turn's prompt, and " +
  "leaves the rest owed", () => {
  const before = owed("2026-11-18T20:00:00.000Z");
  const after = owed("2026-11-18T20:05:00.500Z");
  const prompt = "2026-11-18T20:05:00.400Z";
  assert.deepEqual(compactsTaken([before, after], prompt),
    [[before], [after]]);
  // A boundary in the prompt's own millisecond was written before it.
  const same = owed(prompt);
  assert.deepEqual(compactsTaken([same, after], prompt), [[same], [after]]);
  // A prompt's stamp that does not parse takes them all.
  assert.deepEqual(compactsTaken([before, after], ""),
    [[before, after], []]);
  // A boundary that does not parse is taken, the rest as their stamps say.
  const unparsed = owed("not a time");
  assert.deepEqual(compactsTaken([unparsed, after], prompt),
    [[unparsed], [after]]);
});

test("the keys no current version writes are `compacts` and those under " +
  "`compact:` and `compact-command:`", () => {
  for (const k of ["compacts", "compact:a", "compact-command:a"]) {
    assert.equal(unwrittenCompactKey(k), true, k);
  }
  for (const k of ["compacts-kept", "compactsx", "receipt-compacts:a",
    "compact", "receipts"]) {
    assert.equal(unwrittenCompactKey(k), false, k);
  }
});
