// Draw a figures document as the band, the account row, the rows above
// the prompt or under the footer line, the receipt or the start line, to
// look at the grid's rows from real figures in a terminal.
//
//   node plugins/agentree-statusline/scripts/draw-figures.ts FILE [--cols N] [--part PART]
//        [--phase running|done] [--hide PATH ...] [--rate N]
//        [--home DIR] [--status STATUS_FILE]
//        [--rows YAML] [--right-edge N] [--inset N]
//        [--hint TEXT] [--plain]
//
// FILE is a figures document, such as one of tests/fixtures/figures/,
// whose records' null fields may be left out, as those leave them.
// A status document draws the band's 🎤 🤖 🎮 rows wherever they are
// placed (--part band, the default), the 💳 account row (--part
// account), the start line (--part start), what the plugin draws above the
// prompt (--part above): the rows whose rows.<row>.place is "above", the
// account row first where it is one of them, each indented --inset
// columns; or what it draws under
// Claude Code's footer line (--part footer): --hint, standing for Claude
// Code's own line, then the rows whose place is "footer", the account
// row first where it is one of them, each after --inset blanks, the
// columns Claude Code's container stands in; or, with account-place
// "tail" (--part tail), the account as the tail of that line, after
// Claude Code's " · ".  --inset also draws the band (but for the rows
// above the prompt) and the account row that much narrower, as the plugin
// does under the footer line, and the receipt's 🎤 🤖 🎮 rows that far in
// and that much narrower, as the plugin stamps them to stack on those;
// --right-edge is the columns every row ends short of the terminal's
// edge, RIGHT_EDGE by default.  The plugin's own are --inset 2 (hint-inset)
// and --right-edge 5 (right-edge, derived from the default places).  A
// cost document
// draws the receipt.  --rate is the 🛫 the plugin would pass, in tokens a
// second.  --home stands for HOME, "${HOME}" by default, which is what
// the fixtures' paths are written under.
// --rows is a rows table as a configuration file sets it, such as
// '{agent: {transcript: true}}', merged field by field over the
// defaults file's (plugin/defaults/config.yaml): each row's place picks the
// part it is drawn in, its live when the band draws it (the done phase
// draws those "always"), and its transcript whether the receipt stamps
// it; 🤖 on the receipt comes from --status, a status document standing
// for the band's last one, as the plugin keeps it.
//
// --agents CASE draws the subagents of the case of
// tests/fixtures/panel/inputs.json whose id, `<group>/<name>`, is CASE,
// such as "corpus/03-tree" or "states/queued", in the band's tree above
// the prompt, each task's `label` standing for its latest progress
// update; --progress is the main thread's.  The inputs' clock is the
// figures documents'.  With --part receipt they go in the --status document,
// and the receipt stamps the turn's agents under 🧵.  --background gives
// the threads open shells and Monitors, as the rows' cases do
// (withBackground).  --session-name is the session's name, as /rename
// sets it, and after a colon Claude Code's colour for it, such as
// "agents-tree:purple".
//
// The clock is drawn in the document's `clock.tz`, as the edge would set
// it, and the terminal's profile is read from the environment.
import { readFileSync } from "node:fs";
import { dirname, join as pathJoin } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { settings, stripAnsi } from "../src/formatting.ts";
import { join, span } from "../src/spans.ts";
import type { Span } from "../src/spans.ts";
import { stripEnd } from "../src/exact.ts";
import type { Dict } from "../src/py.ts";
import {
  FOOTER_JOIN, ROW_NAMES, accountLine, bandLines, bandRows, drawnIn,
  footerTail, rootDrawn,
} from "../src/band.ts";
import type { Phase } from "../src/band.ts";
import type { Live, Place } from "../src/options_spec.ts";
import { receiptLines, stampedOf, startLine } from "../src/receipt.ts";
import { RIGHT_EDGE } from "../src/spec.ts";
import { DEFAULTS_REL, parseDefaults } from "../src/config.ts";
import type { Rows } from "../src/config.ts";
import { OPTIONS } from "../src/options_spec.ts";
import { parseYaml, yamlFlow } from "../src/yaml.ts";
import type { Yaml } from "../src/yaml.ts";
import { corpusAgents, withBackground } from "./gen-row-cases.ts";
import { full } from "../tests/unit/figures_doc.ts";

const USAGE = "usage: draw-figures.ts FILE [--cols N] " +
  "[--part {band,account,above,footer,tail,receipt,start}] " +
  "[--phase {running,done}] " +
  "[--hide PATH] [--rate N] [--home DIR] [--status STATUS_FILE] " +
  "[--rows YAML] [--right-edge N] [--inset N] " +
  "[--hint TEXT] [--agents CASE] [--progress TEXT] " +
  "[--background] [--session-name NAME[:COLOUR]] [--plain]";

function fail(msg: string): never {
  process.stderr.write(USAGE + "\ndraw-figures.ts: error: " + msg + "\n");
  process.exit(2);
}

/** A figures document, filled out as the tests fill a committed one
 * (plugins/agentree-statusline/tests/unit/figures_doc.ts), so a sparse one draws as a written one. */
function read(path: string): Dict {
  return full(JSON.parse(readFileSync(path, "utf8")) as Dict);
}

const parsedCli = (() => {
  try {
    return parseArgs({
      args: process.argv.slice(2),
      options: {
        help: { type: "boolean", short: "h", default: false },
        plain: { type: "boolean", default: false },
        background: { type: "boolean", default: false },
        cols: { type: "string", default: "160" },
        part: { type: "string", default: "" },
        phase: { type: "string", default: "running" },
        hide: { type: "string", multiple: true, default: [] },
        rows: { type: "string", default: "" },
        rate: { type: "string" },
        home: { type: "string", default: "${HOME}" },
        status: { type: "string", default: "" },
        "right-edge": { type: "string", default: String(RIGHT_EDGE) },
        inset: { type: "string", default: "0" },
        hint: {
          type: "string",
          default: "-- INSERT -- ⏵⏵ auto mode on (shift+tab to cycle)",
        },
        agents: { type: "string", default: "" },
        progress: { type: "string", default: "" },
        "session-name": { type: "string", default: "" },
      },
      allowPositionals: true,
      strict: true,
    });
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
  }
})();

if (parsedCli.values.help) {
  process.stdout.write(USAGE + "\n");
  process.exit(0);
}

const file = parsedCli.positionals.at(-1) ?? "";
const cols = Number(parsedCli.values.cols);
const partArg = parsedCli.values.part;
const phase = parsedCli.values.phase as Phase;
const rate: number | null = parsedCli.values.rate !== undefined
  ? Number(parsedCli.values.rate)
  : null;
const home = parsedCli.values.home;
const statusFile = parsedCli.values.status;
const plain = parsedCli.values.plain;
const rowsArg = parsedCli.values.rows;
const agentsCase = parsedCli.values.agents;
const progress = parsedCli.values.progress;
const background = parsedCli.values.background;
const sessionName = parsedCli.values["session-name"];
const rightEdge = Number(parsedCli.values["right-edge"]);
const inset = Number(parsedCli.values.inset);
const hint = parsedCli.values.hint;
const hide: readonly string[] = parsedCli.values.hide;
if (!file) fail("the figures document is required");
if (!Number.isInteger(cols) || cols <= 0) fail("--cols takes a width");
if (!["running", "done"].includes(phase)) fail("--phase: invalid choice");
if (!Number.isInteger(rightEdge) || rightEdge < 0) fail("--right-edge takes a width");
if (!Number.isInteger(inset) || inset < 0) fail("--inset takes a width");

/** The defaults file's rows table with --rows over it, field by field. */
function rowsOf(arg: string): Rows {
  const path = pathJoin(dirname(fileURLToPath(import.meta.url)), "..",
    DEFAULTS_REL);
  const rows = structuredClone(
    parseDefaults(path, readFileSync(path, "utf8")).rows as Rows);
  if (!arg) return rows;
  let got: Yaml;
  try {
    got = parseYaml(arg);
  } catch (err) {
    fail("--rows takes a YAML mapping: " + (err as Error).message);
  }
  if (!(got instanceof Map)) fail("--rows takes a YAML mapping");
  const fields = OPTIONS.rows.fields as { readonly [f: string]:
    { readonly type: string; readonly items?: readonly string[] } };
  for (const [row, rec] of got) {
    if (!(row in rows)) fail("--rows: no row " + yamlFlow(row));
    if (!(rec instanceof Map)) fail("--rows: " + row + " must be a mapping");
    for (const [field, v] of rec) {
      const f = fields[field];
      const ok = f !== undefined && (f.type === "bool"
        ? typeof v === "boolean" : (f.items ?? []).includes(v as string));
      if (!ok) {
        fail("--rows: " + row + "." + field + " cannot be " + yamlFlow(v));
      }
      rows[row][field] = v as string | boolean;
    }
  }
  return rows;
}
const rows = rowsOf(rowsArg);

const fig = read(file);
if (agentsCase || progress) {
  try {
    fig.agents = corpusAgents(agentsCase, progress);
  } catch {
    fail("--agents: no case " + JSON.stringify(agentsCase));
  }
  if (background) {
    fig.agents = withBackground(fig.agents as Dict,
      (fig.clock as Dict).now as number);
  }
}
if (sessionName) {
  const [name, color = ""] = sessionName.split(":");
  fig.transcript = { ...fig.transcript as Dict, session_name: name,
    session_color: color };
}
const mode = fig.mode as string;
const part = partArg || (mode === "cost" ? "receipt" : "band");
if ((part === "receipt") !== (mode === "cost")) {
  fail("--part " + part + " needs a " +
    (part === "receipt" ? "cost" : "status") + " document");
}
const tz = (fig.clock as Dict).tz as string | null;
if (tz) process.env.TZ = tz;
const st = settings(process.env, true, false, rightEdge);

const live = Object.fromEntries(ROW_NAMES.map((r) =>
  [r, rows[r].live as Live]));
const places = Object.fromEntries(ROW_NAMES.map((r) =>
  [r, rows[r].place as Place]));
const stamped = ROW_NAMES.filter((r) => rows[r].transcript);
// Above the prompt the band starts at the terminal's left edge, so its
// rows are indented --inset columns rather than drawn narrower.
const agents = rows.subagents.live as Live;
const band = (place?: Place): Span[][] =>
  bandLines(st, fig, cols, hide, place === "above"
    ? { rate, phase, live, place, places, indent: inset, agents }
    : { rate, phase, live, place, places, inset, agents });
// The tree's root draws 📦 🌿 🔀, and the 💳 row leaves them out.
const rooted = rootDrawn(rows.session.place as Place,
  rows.session.live as Live, phase, hide);
const account = (place?: Place): Span[][] => {
  const row = place === "above"
    ? accountLine(st, fig, hide, cols, home, inset, rooted)
    : accountLine(st, fig, hide, cols - inset, home, 0, rooted);
  return row.length ? [row] : [];
};
// The account row where `place` is its place and the phase draws it.
const accountIn = (place: Place): Span[][] =>
  rows.account.place === place && drawnIn(rows.account.live as Live, phase)
    ? account(place) : [];
const partRenderers: Readonly<Record<string, () => Span[][]>> = {
  band: () => band(),
  account: () => account(),
  above: () => [...accountIn("above"), ...band("above")],
  footer: () => {
    const lead = [span(" ".repeat(inset))];
    return [[span(hint)], ...accountIn("footer"), ...band("footer")]
      .map((l) => inset ? [...lead, ...l] : l);
  },
  tail: () => {
    // Claude Code's line two blanks in, as footerTail reckons it; --hint
    // holds the mode's pill whole, so none is counted apart.
    const tail = footerTail(st, fig, hide, hint, cols, undefined, home,
      rooted);
    return [[span("  " + hint + (tail ? FOOTER_JOIN + tail : ""))]];
  },
  start: () => [startLine(st, fig, hide)],
  receipt: () => {
    const status = statusFile ? read(statusFile) : null;
    if (status && (agentsCase || progress)) {
      status.agents = corpusAgents(agentsCase, progress);
    }
    const main = status
      ? bandRows(st, status, { rate: null, phase: "done" }).main : null;
    return receiptLines(st, fig, cols, hide, false, main, stamped, inset,
      true, rows.subagents.transcript ? stampedOf(status) : null);
  },
};
const renderPart = Object.hasOwn(partRenderers, part)
  ? partRenderers[part]
  : undefined;
if (renderPart === undefined) {
  fail("--part: invalid choice: '" + part + "'");
}
const lines = renderPart();
// In the set Claude Code would draw this terminal's rows in.
const text = lines.map((l) => stripEnd(join(l, false, false, st.truecolor)))
  .join("\n");
process.stdout.write((plain ? stripAnsi(text) : text) + "\n");
