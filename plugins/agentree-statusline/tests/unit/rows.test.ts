// The row builders against their shared cases, tests/fixtures/rows/, which
// scripts/gen-row-cases.ts writes from them.  The generator's output must be
// what is committed, so a change to a builder shows up as a change to the
// cases, made by regenerating them; the start and account cases, written
// under the first profile alone, are replayed under every profile.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join as pathJoin } from "node:path";
import { settings, stripAnsi, visWidth } from "../../src/formatting.ts";
import type { Env } from "../../src/formatting.ts";
import { join, width } from "../../src/spans.ts";
import { RIGHT_EDGE, STALE_MARK_S } from "../../src/spec.ts";
import type { Span } from "../../src/spans.ts";
import type { Dict } from "../../src/py.ts";
import { workspacePieces } from "../../src/cells.ts";
import { draw } from "../../src/grid.ts";
import type { TreeTask } from "../../src/subagent_tasks.ts";
import {
  FOOTER_GAP, FOOTER_JOIN, MODE_PILLS, TAIL_CUT, accountLine, accountText, footerParts, modeOfHint, bandLines, bandRows, fixedKeys, footerTail,
  drawnIn, phaseRows, placedIn,
  workspaceOf,
} from "../../src/band.ts";
import {
  receiptLines, receiptScoped, receiptTurn, stampedOf, startLine,
} from "../../src/receipt.ts";
import type { RowName } from "../../src/band.ts";
import { decodeTurn } from "../../src/figures.ts";
import { PROFILES, spanFrom, spanJson } from "../../scripts/gen-grid-cases.ts";
import {
  OUT, corpusAgents, document, drawAccount, drawStart, generate, inZone,
} from "../../scripts/gen-row-cases.ts";
import type { AccountCase, AgentRunCase, BandCase, ReceiptCase }
  from "../../scripts/gen-row-cases.ts";

type File = { settings: { profiles: { [name: string]: Env } };
  band: (BandCase & { rows: unknown[][][]; lines?: string[] })[];
  receipt: (ReceiptCase & { rows: unknown[][][]; lines?: string[] })[];
  start: { doc: string; hide: string[]; spans: unknown[][];
    line?: string }[];
  account: (AccountCase & { row: unknown[][]; line?: string })[];
  agent_run: (AgentRunCase & { rows: unknown[][][]; lines?: string[] })[] };

const files = readdirSync(OUT).filter((f) => f.endsWith(".json")).sort();

test("the committed cases are the generator's", () => {
  const want = generate();
  assert.deepEqual(files, [...want.keys()].sort());
  for (const f of files) {
    assert.ok(readFileSync(pathJoin(OUT, f), "utf8") === want.get(f),
      f + " differs: run node plugins/agentree-statusline/scripts/gen-row-cases.ts and read the diff");
  }
});

/** Spans as the cases write them, and their joined line where the case
 * has it. */
function same(got: readonly Span[], want: readonly unknown[][],
  line: string | undefined, where: string): void {
  assert.deepEqual(got.map(spanJson), want, where);
  if (line === undefined) return;
  assert.equal(join(got), line, where);
  assert.equal(join(want.map(spanFrom)), line, where);
}

for (const f of files) {
  const data = JSON.parse(readFileSync(pathJoin(OUT, f), "utf8")) as File;
  // Written once, in the first profile's file, since no profile changes
  // them: replayed under every profile.
  for (const [profile, env] of Object.entries(PROFILES)) {
    const st = settings(env);
    test(`${f}'s start cases under ${profile}`, () => {
      for (const c of data.start) {
        same(drawStart(st, document(c.doc), c.hide), c.spans, c.line,
          JSON.stringify([c.doc, c.hide]));
      }
    });
    test(`${f}'s account cases under ${profile}`, () => {
      for (const c of data.account) {
        const where = JSON.stringify([c.doc, c.cols, c.hide, c.indent]);
        same(drawAccount(st, document(c.doc), c), c.row, c.line, where);
      }
    });
  }
}

test("each kind of case has one joined line in each file", () => {
  for (const f of files) {
    const data = JSON.parse(readFileSync(pathJoin(OUT, f), "utf8")) as File;
    for (const [kind, list] of Object.entries({ band: data.band,
      receipt: data.receipt, start: data.start, account: data.account,
      agent_run: data.agent_run })) {
      const joined = (list as Dict[]).filter((c) =>
        c.lines !== undefined || c.line !== undefined);
      assert.equal(joined.length, list.length ? 1 : 0, `${f} ${kind}`);
    }
  }
});

test("the band's columns do not move with the phase or the figures", () => {
  const st = settings({});
  const keys = fixedKeys(st, 155, []);
  for (const id of ["status/01-baseline", "status/03-no-transcript",
    "status/18-agents"]) {
    const fig = document(id);
    for (const phase of ["running", "done"] as const) {
      const rows = inZone(fig, () => phaseRows(bandRows(st, fig,
        { rate: null, phase }), phase));
      for (const r of rows) {
        // Every row is drawn on the same keys to the same right edge, so
        // each column starts where the others' do.
        const drawn = draw(st, r, keys, 155, []);
        assert.equal(width(drawn, st.widths), 155 - RIGHT_EDGE, id);
      }
    }
  }
});

test("the rows under the footer line draw the tree's labels, from the left",
  () => {
    const st = settings({});
    const base = document("status/01-baseline");
    const queued = { ...base,
      transcript: { ...(base.transcript as Dict), queued: 3 } };
    const lines = (fig: Dict) => inZone(fig, () => bandLines(st, fig, 160, [],
      { rate: null, phase: "running", place: "footer" })).map((l) =>
      stripAnsi(join(l)));
    const plain = lines(base);
    assert.match(plain[0], /^🎤 +🟢 turn  \S/u);
    assert.match(plain[1], /^🧵 +🟢 main /u);
    assert.match(plain[2], /^🎮 /u);
    // No tree's lines: each row stands alone.
    assert.ok(!plain.some((l) => /[├╰│]/u.test(l)));
    // 🧵's 📨 between its circle and its name, as the tree draws it.
    assert.match(lines(queued)[1], /^🧵 +🟢 📨3 main /u);
  });

test("a row is drawn while a turn runs unless its live is never, and " +
  "once it ends only where its live is always", () => {
  for (const [live, running, done] of [
    ["never", false, false],
    ["running", true, false],
    ["always", true, true],
  ] as const) {
    assert.equal(drawnIn(live, "running"), running, live + " running");
    assert.equal(drawnIn(live, "done"), done, live + " done");
  }
});

test("a row absent from the places is under the footer line", () => {
  const places = { turn: "above", agent: "footer" } as const;
  for (const [row, place, want] of [
    ["turn", "above", true], ["turn", "footer", false],
    ["agent", "above", false], ["agent", "footer", true],
    ["session", "above", false], ["session", "footer", true],
  ] as const) {
    assert.equal(placedIn(places, row, place), want, row + " " + place);
  }
});

test("each row's live and transcript pick the band's rows and the receipt's",
  () => {
    const st = settings({});
    const status = document("status/01-baseline");
    const cost = document("cost/09-agents");
    const opts = { rate: null, phase: "done" as const };
    const main = inZone(status, () => bandRows(st, status, opts).main);
    // Each row's mark, after the tree's lines; a blank row's " ".
    const marks = (lines: Span[][]) => lines.map((l) =>
      Array.from(stripAnsi(join(l)).replace(/^[\s├╰│─]+/u, ""))[0] ?? " ");
    // live by row, the rows stamped, then what the receipt, as the band's
    // tree from 🎮 down, the band while a turn runs and the band once it
    // ends draw.
    for (const [live, stamped, stamp, running, done] of [
      [{}, ["turn", "agent", "session"], ["🎮", "🧵", "🎤"],
        ["🎤", "🧵", "🎮"], []],
      // The options' defaults.
      [{ agent: "always", session: "always" }, ["turn"], ["🎤"],
        ["🎤", "🧵", "🎮"], ["🧵", "🎮"]],
      // Kept live and stamped too.
      [{ turn: "always", agent: "always", session: "always" },
        ["turn", "agent", "session"], ["🎮", "🧵", "🎤"],
        ["🎤", "🧵", "🎮"], ["🎤", "🧵", "🎮"]],
      // Live while running only, and stamped nowhere.
      [{ session: "running" }, ["turn"], ["🎤"], ["🎤", "🧵", "🎮"], []],
      // In the transcript only.
      [{ turn: "never", agent: "never" }, ["turn", "agent"], ["🧵", "🎤"],
        ["🎮"], []],
      [{ turn: "always", session: "always" }, ["agent"], ["🧵"],
        ["🎤", "🧵", "🎮"], ["🎤", "🎮"]],
    ] as const) {
      const name = JSON.stringify([live, stamped]);
      const receipt = inZone(cost, () => receiptLines(st, cost, 196, [],
        false, main, stamped));
      // The rows, then a blank row and the 🔺🔖 tag line.
      assert.deepEqual(marks(receipt).slice(0, -2), stamp, name);
      assert.equal(marks(receipt).at(-2), " ", name);
      for (const [phase, want] of [["running", running], ["done", done]] as
        const) {
        const band = inZone(status, () => bandLines(st, status, 196, [],
          { ...opts, phase, live }));
        assert.deepEqual(marks(band), want, name + " " + phase);
      }
    }
    // The tag line, its blank row with it, left out without `tags`.
    const untagged = inZone(cost, () => receiptLines(st, cost, 196, [],
      false, main, ["turn"], 0, false));
    assert.deepEqual(marks(untagged), ["🎤"]);
  });

test("a turn that ran subagents stamps them under 🧵, with 🎤 🏁 first, " +
  "and one that ran none stamps 🎤's row of the tree alone", () => {
  const st = settings({});
  const status = document("status/01-baseline");
  const cost = document("cost/09-agents");
  const opts = { rate: null, phase: "done" as const };
  const main = inZone(status, () => bandRows(st, status, opts).main);
  const plain = (lines: { scope: string; spans: Span[] }[]) =>
    lines.map((l) => stripAnsi(join(l.spans)));
  const receipt = (fig: Dict | null, stamped: RowName[] = ["turn"],
    hide: string[] = []) => inZone(cost, () => receiptScoped(st, cost, 196,
    hide, false, main, stamped, 0, true, stampedOf(fig)));
  const flat = receipt(null);
  assert.deepEqual(flat.map((l) => l.scope), ["turn", "blank", "tag"]);
  // The tree's 🎤 row, from the left, with no tree's lines over it.
  assert.match(plain(flat)[0],
    /^🎤 +🏁 turn  Now have a subagent read the strategy\. /u);
  // No agents in the document, or none the turn ran: the same.
  assert.deepEqual(receipt(status), flat);
  // Bluebell and Thistle ended in the turn; the rest it ran still run.
  const doc = corpusAgents("corpus/01-mixed", "All four suites pass");
  const ran = { ...status, agents: { ...doc,
    tasks: (doc.tasks as TreeTask[]).map((t) =>
      ["r2", "r3"].includes(String(t.task.id))
        ? { ...t, task: { ...t.task, status: "completed" } } : t) } };
  assert.deepEqual(receipt({ ...ran, transcript: { ...(status.transcript as
    Dict), turn_s: 1786847000 } }), flat);
  const tree = receipt(ran);
  const lines = plain(tree);
  assert.deepEqual(tree.map((l) => l.scope), ["main", "turn", "agent",
    "agent", "blank", "tag"]);
  assert.match(lines[0], /^🧵 +⚫ main  All four suites pass/u);
  assert.match(lines[1], /^├─ 🎤 +🏁 turn  /u);
  // The agents the turn opened at 1786846520 ran and that ended, in the
  // order they started, none pressing; Quince, still waiting, is not.
  for (const [i, name] of [[2, "Bluebell"], [3, "Thistle"]] as
    const) assert.match(lines[i], new RegExp("^[├╰]─ .*🏁 " + name, "u"));
  assert.ok(lines[3].startsWith("╰─ "));
  assert.ok(!lines.some((l) => l.includes("Quince")));
  assert.ok(!tree.some((l) => l.spans.some((s) => s.press)));
  // The rows keep the receipt's columns: 💰 where the flat 🎤 has it.
  const col = (l: string) => visWidth(l.slice(0, l.indexOf("💰")), st.widths);
  assert.equal(col(lines[1]), col(plain(flat)[0]));
  // 🎮 stamped is the tree's root; the agents hidden, 🎤 alone.
  const rooted = plain(receipt(ran, ["turn", "session"]));
  assert.match(rooted[0], /^🎮 /u);
  assert.match(rooted[1], /^╰─ 🧵 +⚫ main/u);
  assert.deepEqual(receipt(ran, ["turn"], ["agent"]), flat);
});

/** The marks a receipt row's label draws: 🎮, 🧵 ⚫, 🎤 🏁. */
const LABEL_MARKS: ReadonlySet<string> = new Set(["🎮", "🧵", "⚫", "🎤",
  "🏁"]);

test("the receipt's rows inset keep the columns of the rows at none", () => {
  // The band's rows are laid out at the full width wherever they start,
  // so the receipt's, inset to stack on them, keep its columns too: no
  // column drops at a width two columns short of where the band drops it.
  // The marks of each row's label, which the inset's room can cut, are
  // left out.
  const st = settings({});
  const cost = document("cost/09-agents");
  const marks = (line: string): [string, number][] => {
    const out: [string, number][] = [];
    let col = 0;
    for (const ch of Array.from(line)) {
      if (/\p{Extended_Pictographic}/u.test(ch)) out.push([ch, col]);
      col += visWidth(ch, st.widths);
    }
    return out;
  };
  for (let cols = 60; cols <= 200; cols++) {
    const at = (inset: number) => inZone(cost, () => receiptLines(st, cost,
      cols, ["name.tag"], false, null, undefined, inset))
      .map((l) => marks(stripAnsi(join(l))).filter(([m]) =>
        !LABEL_MARKS.has(m)));
    assert.deepEqual(at(2), at(0), String(cols));
  }
});

test("name.tag hides both tag lines and the receipt's blank row", () => {
  const st = settings({});
  const status = document("status/01-baseline");
  const cost = document("cost/09-agents");
  assert.ok(startLine(st, status).length > 0);
  assert.deepEqual(startLine(st, status, ["name.tag"]), []);
  const all = inZone(cost, () => receiptLines(st, cost, 196, []));
  const less = inZone(cost, () => receiptLines(st, cost, 196, ["name.tag"]));
  // The blank row and the 🔺🔖 line go; the rows stay.
  assert.deepEqual(less, all.slice(0, -2));
});

test("the tag lines carry the account's limits as the 💳 row draws them",
  () => {
    const st = settings({});
    const status = document("status/18-agents");
    const cost = document("cost/10-turn-id");
    const start = (hide: string[] = []) =>
      stripAnsi(join(inZone(status, () => startLine(st, status, hide))));
    const end = (hide: string[] = []) => stripAnsi(join(inZone(cost, () =>
      receiptLines(st, cost, 196, hide)).at(-1)!));
    // The start line from the status document's `limits`, the receipt's
    // from the cost document's `usage.plan`, each between the turn's id
    // and 📅, without the resets.
    assert.equal(start(),
      "🔻🔖 p-fork  💳 🔋  15٪  🪫  87٪  📅 2026-08-16  🕐 01:23:20");
    assert.equal(end(),
      "🔺🔖 8f37748e #12  💳 🔋  41٪  🪫  63٪  📅 2026-08-16  🕐 02:23:20");
    // `*.plan.five_hour` and `tag.plan.five_hour` hide 🔋 on both, and
    // the 💳 row's own path does not.
    for (const hide of [["*.plan.five_hour"], ["tag.plan.five_hour"]]) {
      assert.equal(start(hide),
        "🔻🔖 p-fork  💳 🪫  87٪  📅 2026-08-16  🕐 01:23:20");
      assert.equal(end(hide),
        "🔺🔖 8f37748e #12  💳 🪫  63٪  📅 2026-08-16  🕐 02:23:20");
    }
    assert.equal(start(["account.plan.five_hour"]), start());
    assert.equal(end(["tag.plan.week"]),
      "🔺🔖 8f37748e #12  💳 🔋  41٪  📅 2026-08-16  🕐 02:23:20");
    // Both windows hidden, 💳 goes with them.
    assert.equal(start(["tag.plan"]),
      "🔻🔖 p-fork  📅 2026-08-16  🕐 01:23:20");
  });

test("a tag line with no limits known leaves 💳 out", () => {
  const st = settings({});
  const status = document("status/18-agents");
  const cost = document("cost/10-turn-id");
  const bare = { ...status, limits: { ...(status.limits as Dict),
    session_pct: null, weekly_pct: null } };
  const usage = cost.usage as Dict;
  const unplanned = { ...cost, usage: { ...usage, plan: {
    ...(usage.plan as Dict), session_pct: null, weekly_pct: null } } };
  assert.equal(stripAnsi(join(inZone(bare, () => startLine(st, bare)))),
    "🔻🔖 p-fork  📅 2026-08-16  🕐 01:23:20");
  assert.equal(stripAnsi(join(inZone(unplanned, () =>
    receiptLines(st, unplanned, 196, [])).at(-1)!)),
  "🔺🔖 8f37748e #12  📅 2026-08-16  🕐 02:23:20");
});

test("the receipt bills the cost line's turn", () => {
  const fig = document("cost/09-agents");
  const turns = (fig.turns as { [k: string]: unknown }[]).map(decodeTurn);
  const i = receiptTurn(turns);
  assert.ok(turns[i].calls && !turns[i].agent && !turns[i].compact);
  assert.equal(i, turns.length - 1);
  assert.equal(receiptTurn([]), -1);
});

test("the 💳 account's own row ends where the band's rows end, in colour", () => {
  const st = settings({});
  const fig = document("status/01-baseline");
  const row = inZone(fig, () => accountLine(st, fig, [], 196));
  const text = join(row.map((s) => ({ ...s, colour: null, dim: false,
    bold: false, bg: null })));
  assert.equal(width(row, st.widths), 196 - RIGHT_EDGE);
  // The footer tail's parts on the row: the project's workspace from the
  // first column, and the global 💳 and its windows FOOTER_GAP before 📅
  // 🕐, flush right.
  const plain = inZone(fig, () => accountText(st, fig, []));
  const [ws, acct, clock] = footerParts(plain);
  assert.ok(text.startsWith(ws + "  "), text);
  assert.ok(text.endsWith("  " + acct + " ".repeat(FOOTER_GAP) + clock), text);
  assert.ok(row.some((s) => s.colour), "no colour kept");
  assert.deepEqual(inZone(fig, () => accountLine(st, fig, ["account"], 196)),
    []);
  // Indented, as above the prompt: as many blanks first, and the same end.
  const indented = inZone(fig, () => accountLine(st, fig, [], 196, "", 2));
  assert.ok(stripAnsi(join(indented)).startsWith("  📦"));
  assert.equal(width(indented, st.widths), 196 - RIGHT_EDGE);
});

test("the 💳 row draws 🔀 and 🎨, each hidden by its path, and sheds in order",
  () => {
    const st = settings({});
    const fig = document("status/04-pr-and-style");
    const plain = (hide: string[], cols: number) =>
      stripAnsi(join(inZone(fig, () => accountLine(st, fig, hide, cols))));
    const wide = plain([], 200);
    for (const m of ["💳", "📦", "🌿", "📁", "🔀", "🎨", "📅", "🕐", "🔜"]) {
      assert.ok(wide.includes(m), m + " missing from " + wide);
    }
    assert.ok(wide.indexOf("📦") < wide.indexOf("📁") &&
      wide.indexOf("📁") < wide.indexOf("🔀") &&
      wide.indexOf("🔀") < wide.indexOf("🎨") &&
      wide.indexOf("🎨") < wide.indexOf("💳") &&
      wide.indexOf("💳") < wide.indexOf("📅"), wide);
    assert.ok(!plain(["account.workspace.pr"], 200).includes("🔀"));
    assert.ok(!plain(["account.workspace.style"], 200).includes("🎨"));
    // Narrower and narrower, the pieces leave one at a time in their
    // order, and only then is the row cut.
    const order = ["🎨", "🔀", "📁", "📅", "🕐", "🔜"];
    let gone = 0;
    for (let cols = 200; cols >= 30; cols--) {
      const line = plain([], cols);
      assert.ok(visWidth(line, st.widths) <= cols - RIGHT_EDGE, line);
      const left = order.filter((m) => !line.includes(m)).length;
      assert.ok(left >= gone, line);
      gone = left;
      assert.deepEqual(order.slice(left).filter((m) => !line.includes(m)),
        [], line);
      if (line.includes("…")) assert.equal(left, order.length, line);
    }
    assert.equal(gone, order.length);
    assert.ok(plain([], 30).endsWith("…"));
  });

test("a narrow 💳 row sheds its credits whole, after 📁 and before 📅 🕐",
  () => {
    const st = settings({});
    const base = document("status/04-pr-and-style");
    const now = (base.clock as Dict).now as number;
    const drawn = (credit: Dict) => ({ credit, tint: null });
    const fig = { ...base, credits: { original: false, drawn: [
      drawn({ id: "c", kind: "cloud", remaining: 4.42, granted: 250,
        expires_at: now + 15 * 3600 }),
      drawn({ id: "p", kind: "promo", remaining: 200, granted: 200,
        expires_at: now + 9.6 * 86400 })] } };
    const plain = (cols: number) =>
      stripAnsi(join(inZone(fig, () => accountLine(st, fig, [], cols))));
    const cloud = "⛅ $4.4 🔜 15h", promo = "🎁 $200 🔜 9.6d";
    const wide = plain(200);
    assert.ok(wide.includes(cloud + "  " + promo + "    📅"), wide);
    // At every width both credits are drawn whole or neither is; they go
    // only once 🎨 🔀 📁 have, and before 📅 and 🕐 do.
    for (let cols = 200; cols >= 30; cols--) {
      const line = plain(cols);
      const has = (m: string): boolean => line.includes(m);
      if (has("⛅") || has("🎁")) {
        assert.ok(has(cloud) && has(promo), cols + " " + line);
      } else {
        assert.ok(!has("🎨") && !has("🔀") && !has("📁"), cols + " " + line);
      }
      if (!has("📅") || !has("🕐")) assert.ok(!has("⛅"), cols + " " + line);
    }
    // Narrow enough for the credits to go, and 📅 🕐 to stay.
    const credited = plain(110);
    assert.ok(!credited.includes("⛅") && !credited.includes("🎁") &&
      credited.includes("📅") && credited.includes("🕐") &&
      !credited.includes("…"), credited);
    // Narrower still, 📅 and 🕐 go too, and no credit comes back.
    const narrower = plain(70);
    assert.ok(!narrower.includes("📅") && !narrower.includes("🕐") &&
      !narrower.includes("⛅") && !narrower.includes("$"), narrower);
    // Narrower again, the 🔜s go and the windows stay.
    const bare = plain(64);
    assert.ok(!bare.includes("🔜") && bare.includes("🔋") &&
      bare.includes("🪫") && !bare.includes("…"), bare);
  });

test("rows inset under the footer line keep the columns of a row at full width", () => {
  // Claude Code draws the footer line's container hint-inset columns in;
  // drawn at the full width there, every cell of the band stood that many
  // columns right of a row drawn at the full width.  At the default edge,
  // and at 0, where the band under the footer line takes the [-]'s
  // columns back.
  for (const edge of [RIGHT_EDGE, 0]) {
    const st = settings({}, true, false, edge);
    const fig = document("status/18-agents");
    const hide = ["*.plan.five_hour", "*.context.share", "*.tokens.cache"];
    const plain = (r: readonly Span[]): string => stripAnsi(join(r));
    /** The terminal column each of `marks` starts at in `line`. */
    const at = (line: string): number[] =>
      ["💰", "🧩", "⌛", "🚦", "🪫"].map((m) => {
        const i = line.lastIndexOf(m);
        assert.ok(i >= 0, m + " missing from " + line);
        return visWidth(line.slice(0, i), st.widths);
      });
    for (const cols of [120, 160, 196]) {
      const opts = { rate: null, phase: "running" as const };
      const keys = fixedKeys(st, cols, hide);
      // The main row as an agent row, `  ◯ ` chrome and all, at the full
      // width.
      const main = inZone(fig, () => bandRows(st, fig, opts)).main;
      const full = plain(draw(st, { ...main, scope: "agent", depth: 1 },
        keys, cols, hide));
      for (const inset of [0, 2]) {
        const band = inZone(fig, () => bandLines(st, fig, cols, hide,
          { ...opts, inset }));
        for (const row of band) {
          const line = " ".repeat(inset) + plain(row);
          assert.equal(visWidth(line, st.widths), cols - edge,
            [edge, cols, inset, line].join(" "));
        }
        const line = " ".repeat(inset) + plain(band[1]);
        assert.deepEqual(at(line), at(full),
          [edge, cols, inset, line].join(" "));
        // The 💳 row ends where they do, on a terminal wide enough for it.
        if (cols < 160) continue;
        const acct = " ".repeat(inset) + plain(inZone(fig, () =>
          accountLine(st, fig, hide, cols - inset)));
        assert.equal(visWidth(acct, st.widths), cols - edge,
          [edge, cols, inset, acct].join(" "));
      }
    }
  }
});

test("the footer's tail ends on the 💳 account details where the band's rows end", () => {
  const st = settings({});
  const fig = document("status/01-baseline");
  const hint = "-- INSERT -- ⏵⏵ auto mode on (shift+tab to cycle)";
  const text = inZone(fig, () => accountText(st, fig, []));
  assert.ok(text.includes("💳"), text);
  // The workspace first, 📦 🌿 📁, as 🎮's label draws it.
  assert.ok(text.startsWith("📦") && text.indexOf("📁") < text.indexOf("💳"),
    text);
  assert.ok(!inZone(fig, () => accountText(st, fig, ["account.workspace"]))
    .includes("📦"));
  const tail = inZone(fig, () => footerTail(st, fig, [], hint, 240));
  // The workspace, 💳 and 📅 🕐, FOOTER_GAP apart where the row has room,
  // each run of spaces one space and blanks, since Claude Code draws a run
  // of them as one.
  const blanked = (t: string) =>
    t.replace(/ {2,}/g, (r) => " " + "\u2800".repeat(r.length - 1));
  const parts = footerParts(text);
  assert.equal(parts.length, 3, text);
  const kept = blanked(parts.join(" ".repeat(FOOTER_GAP)));
  assert.ok(tail.endsWith(kept) && !/  /.test(tail), tail);
  // Two blanks in, the hint, Claude Code's " · ", then the tail: to the
  // band's right edge, padded with blanks no trim takes.
  assert.equal(2 + visWidth(hint, st.widths) +
    visWidth(FOOTER_JOIN, st.widths) + visWidth(tail, st.widths),
  240 - RIGHT_EDGE - TAIL_CUT);
  // The mode's pill, left out of the hint, is drawn before it all the same.
  const bare = "-- INSERT -- 2 shells";
  const auto = inZone(fig, () => footerTail(st, fig, [], bare, 240, "auto"));
  assert.equal(2 + visWidth(MODE_PILLS.auto + FOOTER_JOIN + bare, st.widths) +
    visWidth(FOOTER_JOIN, st.widths) + visWidth(auto, st.widths),
  240 - RIGHT_EDGE - TAIL_CUT);
  // Before "(shift+tab to cycle)" the pill is drawn with one space.
  const cyc = "-- INSERT -- (shift+tab to cycle)";
  const cycTail = inZone(fig, () => footerTail(st, fig, [], cyc, 240, "auto"));
  assert.equal(2 + visWidth("-- INSERT -- " + MODE_PILLS.auto +
    " (shift+tab to cycle)", st.widths) + visWidth(FOOTER_JOIN, st.widths) +
    visWidth(cycTail, st.widths), 240 - RIGHT_EDGE - TAIL_CUT);
  // Each shape the hint was seen in, by what the footer drew for it.
  const drawn: [string, string, string][] = [
    ["-- INSERT -- (shift+tab to cycle)", "plan",
      "-- INSERT -- ⏸ plan mode on (shift+tab to cycle)"],
    ["-- INSERT -- plan mode on (shift+tab to cycle)", "plan",
      "-- INSERT -- ⏸ plan mode on (shift+tab to cycle)"],
    ["-- INSERT --", "default", "-- INSERT -- ⏸ manual mode on"],
    ["-- INSERT -- manual mode on", "default", "-- INSERT -- ⏸ manual mode on"],
    ["-- INSERT -- 2 shells", "acceptEdits",
      "-- INSERT -- ⏵⏵ accept edits on · 2 shells"],
  ];
  for (const [h, mode, line] of drawn) {
    const t = inZone(fig, () => footerTail(st, fig, [], h, 240, mode));
    assert.equal(2 + visWidth(line + FOOTER_JOIN, st.widths) +
      visWidth(t, st.widths), 240 - RIGHT_EDGE - TAIL_CUT, h);
  }
  // The words are the mode turned off; the one turned on is the next.
  assert.equal(modeOfHint("-- INSERT -- accept edits on (shift+tab to cycle)"),
    "plan");
  assert.equal(modeOfHint("-- INSERT -- auto mode on (shift+tab to cycle)"),
    "default");
  assert.equal(modeOfHint("-- INSERT -- (shift+tab to cycle)"), undefined);
  assert.equal(tail.trimStart(), tail);
  // Too narrow a row: the gaps down to one, and the " · " alone parts the
  // two.
  assert.equal(inZone(fig, () => footerTail(st, fig, [], hint, 40)),
    blanked(parts.join(" ")));
  assert.equal(inZone(fig, () => footerTail(st, fig, ["account"], hint, 240)),
    "");
  // 🔋 hidden in every row takes its 🔜 with it, and leaves 🪫's.
  const no5h = inZone(fig, () => accountText(st, fig, ["*.plan.five_hour"]));
  assert.ok(!no5h.includes("🔋") && no5h.includes("🪫"), no5h);
  assert.equal(no5h.split("🔜").length, text.split("🔜").length - 1, no5h);
});

test("a hidden context.share leaves 🧠's size and drops its ٪", () => {
  const st = settings({});
  const fig = document("status/01-baseline");
  const opts = { rate: null, phase: "running" as const };
  const ctx = (hide: string[]) => inZone(fig, () =>
    bandLines(st, fig, 196, hide, opts)).map((l) => join(l));
  const all = ctx([]);
  const less = ctx(["*.context.share"]);
  // 🎤's growth and 🤖's size both lose their ٪; the columns stay put.
  for (const i of [0, 1]) {
    assert.match(all[i], /🧠[^🧩]*٪/u);
    assert.doesNotMatch(less[i], /🧠[^🧩]*٪/u);
    const col = (s: string) =>
      visWidth(stripAnsi(s.slice(0, s.indexOf("🧩"))), st.widths);
    assert.equal(col(less[i]), col(all[i]));
  }
});

test("📁 draws the whole path, the project's own folder in 📦's colour", () => {
  const fig = document("status/01-baseline");
  const ws = (dir: string, git: Dict) => workspaceOf({ ...fig,
    git: { ...(fig.git as Dict), in_git: true, ...git },
    payload: { ...(fig.payload as Dict), current_dir: dir } }, "/home/u");
  // The path as drawn, the project's folder in [brackets].
  const at = (dir: string, git: Dict) => {
    const w = ws(dir, git);
    if (!w.dirProject) return w.dir;
    const [a, b] = w.dirProject;
    return w.dir.slice(0, a) + "[" + w.dir.slice(a, b) + "]" + w.dir.slice(b);
  };
  const repo = { toplevel: "/home/u/repo", main_root: "/home/u/repo" };
  assert.equal(at("/home/u/repo", repo), "~/[repo]");
  assert.equal(at("/home/u/repo/mod", repo), "~/[repo]/mod");
  assert.equal(at("/home/u/repository", repo), "~/repository");
  assert.equal(at("/srv/repo/mod", { toplevel: "/srv/repo",
    main_root: "/srv/repo" }), "/srv/[repo]/mod");
  // A worktree's paths are the main checkout's project, under its root.
  assert.equal(at("/home/u/repo/.claude/worktrees/w/mod",
    { toplevel: "/home/u/repo/.claude/worktrees/w", main_root: "/home/u/repo" }),
  "~/[repo]/.claude/worktrees/w/mod");
  // Drawn: 📁 and the path in blue, the project's folder in 📦's colour.
  const dir = workspacePieces(ws("/home/u/repo/mod", repo))
    .find((p) => p.path === "workspace.dir")!;
  assert.deepEqual(dir.spans.map((s) => [s.text, s.colour]),
    [["📁~/", "F_BLU"], ["repo", "F_PROJ"], ["/mod  ", "F_BLU"]]);
});

test("🎤's ⛳ is the turn's own report alone; 🤖's takes a live agent's", () => {
  const st = settings({});
  const fig = document("status/01-baseline");
  const opts = { rate: null, phase: "running" as const };
  const now = ((fig.clock as Dict).now as number);
  const text = (spans: readonly Span[] | undefined) =>
    (spans ?? []).map((s) => s.text).join("");
  const at = (eta: number[]) => {
    const f = { ...fig, transcript: { ...(fig.transcript as Dict), eta,
      agent_etas: [[now + 600, now]] } };
    return inZone(f, () => bandRows(st, f, opts));
  };
  const none = at([]);
  assert.equal(text(none.turn.cells.eta), "");
  assert.match(text(none.main.cells.eta), /^⛳ +10m$/);
  const own = at([now - 60, 180]);
  assert.match(text(own.turn.cells.eta), /^⛳ +2m$/);
  assert.match(text(own.main.cells.eta), /^⛳ +10m$/);
});

test("⛳ stops at the turn's end, and a sign-off at zero is not drawn idle",
  () => {
    const st = settings({});
    const fig = document("status/01-baseline");
    const opts = { rate: null, phase: "done" as const };
    const now = ((fig.clock as Dict).now as number);
    const text = (spans: readonly Span[] | undefined) =>
      (spans ?? []).map((s) => s.text).join("");
    const at = (eta: number[], idle_at: number) => {
      const f = { ...fig, transcript: { ...(fig.transcript as Dict), eta,
        agent_etas: [], idle_at } };
      return inZone(f, () => bandRows(st, f, opts));
    };
    // Estimated 2m at now-10m, idle since now-5m: 3m over, not 8m.
    const over = at([now - 600, 120], now - 300);
    assert.match(text(over.turn.cells.eta), /^⛳ +\+3m$/);
    assert.match(text(over.main.cells.eta), /^⛳ +\+3m$/);
    const signed = at([now - 600, 0], now - 590);
    assert.equal(text(signed.turn.cells.eta), "");
    assert.equal(text(signed.main.cells.eta), "");
    // Still answering, a sign-off's overrun counts on.
    const busy = at([now - 600, 0], 0);
    assert.match(text(busy.turn.cells.eta), /^⛳ +\+10m$/);
  });

test("an ∞ ⛳ reads ∞ on 🎤 and 🤖, answering or idle, and a live agent's " +
  "∞ makes 🤖's ∞", () => {
  const st = settings({});
  const fig = document("status/01-baseline");
  const now = ((fig.clock as Dict).now as number);
  const text = (spans: readonly Span[] | undefined) =>
    (spans ?? []).map((s) => s.text).join("");
  // The turn opened three hours ago.
  const turn_s = now - 10800;
  const at = (eta: number[], agent_etas: number[][], idle_at: number) => {
    const f = { ...fig, transcript: { ...(fig.transcript as Dict), eta,
      agent_etas, idle_at, turn_s } };
    return inZone(f, () => bandRows(st, f, { rate: null,
      phase: idle_at ? "done" as const : "running" as const }));
  };
  for (const idle of [0, now - 300]) {
    const own = at([now - 3600, Infinity], [], idle);
    assert.match(text(own.turn.cells.eta), /^⛳ +∞$/u);
    assert.match(text(own.main.cells.eta), /^⛳ +∞$/u);
  }
  // An agent at ∞ waits on a person, so its silence past ETA_LIVE_S
  // still holds 🤖 open within the turn; a finite one that silent, or an
  // ∞ from before the turn, an agent that may have died unseen, does not.
  for (const last of [now, now - 7200]) {
    const kid = at([now - 60, 120], [[Infinity, last]], 0);
    assert.match(text(kid.turn.cells.eta), /^⛳ +1m$/u);
    assert.match(text(kid.main.cells.eta), /^⛳ +∞$/u);
  }
  for (const gone of [[now + 600, now - 7200], [Infinity, now - 14400]]) {
    const rows = at([now - 60, 120], [gone], 0);
    assert.match(text(rows.main.cells.eta), /^⛳ +1m$/u, String(gone));
  }
});

test("🎤 carries the model and 🛫, and a running tool's time in 🛫's column", () => {
  const st = settings({});
  const fig = document("status/01-baseline");
  const opts = { rate: 1500, phase: "running" as const };
  const text = (spans: readonly Span[] | undefined) =>
    (spans ?? []).map((s) => s.text).join("");
  const rows = inZone(fig, () => bandRows(st, fig, opts));
  assert.ok(text(rows.turn.cells.model).length > 0);
  // Three columns of figure, its decimal among them, then the unit.
  assert.match(text(rows.turn.cells.rate), /^🛫 [ \d.]{3}[kM ]$/);
  // 🤖 has the model its next turn runs on, the same as 🎤's, and while
  // it answers, 🤖 and how long in 🛫's.
  assert.equal(text(rows.main.cells.model), text(rows.turn.cells.model));
  const idle = inZone(fig, () => bandRows(st, fig, { ...opts,
    phase: "done" as const }));
  assert.equal(text(idle.main.cells.model), text(rows.turn.cells.model));
  assert.match(text(rows.main.cells.rate), /^(🤖 +\S+)?$/);
  assert.ok(!rows.main.label.some((p) => p.path === "chat.doing"));
  // A tool running for 90 seconds: 🔧 and its time where the rate was, and
  // not on 🤖's label.
  const now = ((fig.clock as Dict).now as number);
  const tooled = { ...fig, transcript: { ...(fig.transcript as Dict),
    tool_at: now - 90 } };
  const t = inZone(tooled, () => bandRows(st, tooled, opts));
  assert.match(text(t.turn.cells.rate), /^🔧 +1\.5m$/);
  assert.ok(!t.main.label.some((p) => p.path === "chat.doing"));
  // A wait ranks before a running tool: 🚦 on 🤖, and 🎤 keeps the rate.
  const waited = { ...fig, transcript: { ...(fig.transcript as Dict),
    tool_at: now - 90, wait_at: now - 30 } };
  const w = inZone(waited, () => bandRows(st, waited, opts));
  assert.match(text(w.turn.cells.rate), /^🛫 [ \d.]{3}[kM ]$/);
  assert.match(text(w.main.cells.rate), /^🚦 +30s$/);
});

test("🎤's ⌛ counts to now while the turn runs, and is dur_s between turns",
  () => {
    const st = settings({});
    const fig = document("status/01-baseline");
    const now = ((fig.clock as Dict).now as number);
    const text = (spans: readonly Span[] | undefined) =>
      (spans ?? []).map((s) => s.text).join("");
    // Opened 10 minutes ago, its last record 5 minutes old: a tool has
    // run since then without writing one.
    const ts = new Date((now - 600) * 1000).toISOString()
      .replace(/\.\d+Z$/, "Z");
    const f = { ...fig, open_turn: { ...(fig.open_turn as Dict), ts,
      dur_s: 300 } };
    const clock = (phase: "running" | "done") => text(inZone(f,
      () => bandRows(st, f, { rate: null, phase })).turn.cells.clock);
    assert.match(clock("running"), /^⌛ +10m$/);
    assert.match(clock("done"), /^⌛ +5m$/);
    // Its answer ended, as in the second 🎤 is held after the receipt:
    // to the end of the answer, as the receipt reads.
    const idle = { ...f, transcript: { ...(fig.transcript as Dict),
      idle_at: now - 300 } };
    assert.match(text(inZone(idle, () => bandRows(st, idle,
      { rate: null, phase: "running" })).turn.cells.clock), /^⌛ +5m$/);
    // A clock that puts the start after the last record keeps dur_s.
    const ahead = { ...f, open_turn: { ...(f.open_turn as Dict),
      ts: new Date((now - 60) * 1000).toISOString()
        .replace(/\.\d+Z$/, "Z") } };
    assert.match(text(inZone(ahead, () => bandRows(st, ahead,
      { rate: null, phase: "running" })).turn.cells.clock), /^⌛ +5m$/);
  });

test("a plan reading STALE_MARK_S old marks each 💳 figure with 🧊 and " +
  "its age, in the text", () => {
  const st = settings({});
  const fig = document("status/01-baseline");
  const now = (fig.clock as Dict).now as number;
  const read = (asOf: number) => {
    const usage = fig.usage as Dict;
    const doc = { ...fig, usage: { ...usage,
      reading: { ...(usage.reading as Dict), as_of: asOf } } };
    return stripAnsi(join(inZone(doc, () => accountLine(st, doc, [], 196))));
  };
  assert.doesNotMatch(read(now - 60), /🧊/);
  assert.doesNotMatch(read(now - STALE_MARK_S + 1), /🧊/);
  // Three hours old: right after each window's share, after its group's
  // 🔜, and before the next group's.
  assert.match(read(now - 3 * 3600),
    /💳 🔜 \S+ 🔋 +\S+٪ 🧊3h  🔜 \S+ 🪫 +\S+٪ 🧊3h {4}📅/);
});

/** The 💳 row's windows, from 💳 to before 📅, as its own row draws them
 * and as the footer's tail does, which must agree. */
function accountWindows(id: string, hide: string[]): string {
  const st = settings({});
  const fig = document(id);
  const cut = (s: string): string => s.slice(s.indexOf("💳"),
    s.indexOf("📅")).trimEnd();
  const row = cut(stripAnsi(join(inZone(fig, () =>
    accountLine(st, fig, hide, 240)))));
  assert.equal(cut(inZone(fig, () => accountText(st, fig, hide))), row);
  return row;
}

test("each 🔜 leads the 💳 windows that reset then, the soonest first", () => {
  assert.equal(accountWindows("status/01-baseline", []),
    "💳 🔜 6.7m 🔋  15٪  🔜 1.9d 🪫  87٪");
  // A weekly window resetting with 🪫 joins its group, a blank after it;
  // one resetting later is a group of its own, after.
  assert.equal(accountWindows("status/weekly-windows", []),
    "💳 🔜 6.7m 🔋  15٪  🔜 1.9d 🪫  87٪ 🎼  30٪  🔜 3.9d 🎭  56٪");
  assert.equal(accountWindows("status/fable-own-reset", []),
    "💳 🔜 6.7m 🔋  15٪  🔜 1.9d 🪫  87٪  🔜 2.9d 🦊  12٪");
});

test("a hidden 💳 window leaves its group, and an empty group its 🔜",
  () => {
    // 🔋 hidden: the first 🔜 is 🪫's, right after 💳.
    assert.equal(accountWindows("status/fable-own-reset",
      ["*.plan.five_hour"]), "💳 🔜 1.9d 🪫  87٪  🔜 2.9d 🦊  12٪");
    // 🪫 hidden: its 🔜 stays for the window that resets with it.
    assert.equal(accountWindows("status/weekly-windows", ["*.plan.week"]),
      "💳 🔜 6.7m 🔋  15٪  🔜 1.9d 🎼  30٪  🔜 3.9d 🎭  56٪");
    assert.equal(accountWindows("status/weekly-windows",
      ["account.plan.sonnet"]), "💳 🔜 6.7m 🔋  15٪  🔜 1.9d 🪫  87٪ 🎼  30٪");
  });
