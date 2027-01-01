#!/usr/bin/env node
/**
 * Say how the grid fixtures changed since a commit, case by case.
 *
 *   node scripts/diff-grid-fixtures.ts                      # against HEAD
 *   node scripts/diff-grid-fixtures.ts master~3             # against a commit
 *   node scripts/diff-grid-fixtures.ts HEAD iterm-tmux.json --show 10
 *
 * tests/fixtures/grid/*.json are far too long to read as a diff: thousands of
 * draw cases, each a row drawn at a width under a set of cells, hidden paths
 * and spill, as spans. After regenerating them, this matches each draw case
 * with the one at BASE that has the same row, cells, width, hidden paths and
 * spill, and prints one summary line per file plus the first `--show` cases
 * whose rendered text changed.
 */
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

export type DrawCase = {
  readonly row: string;
  readonly keys: readonly string[];
  readonly cols: number;
  readonly hide: readonly string[];
  readonly spill: boolean;
  readonly spans: readonly (readonly unknown[])[];
};

export type GridFixture = {
  readonly rows: unknown;
  readonly layout: readonly unknown[];
  readonly draw: readonly DrawCase[];
};

export type DiffArgs = {
  readonly base: string;
  readonly files: readonly string[];
  readonly show: number;
};

export type ParseResult<T> =
  | { readonly kind: "ok"; readonly value: T }
  | { readonly kind: "help"; readonly text: string }
  | { readonly kind: "error"; readonly message: string };

const REPO = path.dirname(
  path.dirname(path.resolve(fileURLToPath(import.meta.url))),
);
const GRID = path.join("tests", "fixtures", "grid");

/** Deterministic key-sorted JSON serialization (matches Python sort_keys=True). */
export const canonicalJson = (value: unknown): string => {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Readonly<Record<string, unknown>>)
      .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value);
};

/** What a draw case is drawn from: two with the same key are one case. */
export const caseKey = (c: DrawCase): string =>
  JSON.stringify([c.row, c.keys, c.cols, c.hide, c.spill]);

/** Plain text of a draw case's spans. */
export const caseText = (c: DrawCase): string =>
  c.spans.map((span) => String(span[0] ?? "")).join("");

/** Compare one grid fixture against its baseline and return output lines. */
export const formatComparison = (
  name: string,
  base: string,
  oldFixture: GridFixture | null,
  newFixture: GridFixture,
  show: number,
): readonly string[] => {
  if (oldFixture === null) {
    return [`${name} not at ${base}`];
  }
  const oldByKey = new Map(oldFixture.draw.map((c) => [caseKey(c), c] as const));
  const newByKey = new Map(newFixture.draw.map((c) => [caseKey(c), c] as const));

  const changed = [...oldByKey.entries()].flatMap(([key, oldCase]) => {
    const newCase = newByKey.get(key);
    return newCase !== undefined &&
        canonicalJson(oldCase.spans) !== canonicalJson(newCase.spans)
      ? [{ key, oldCase, newCase }]
      : [];
  });
  const retext = changed.filter(
    ({ oldCase, newCase }) => caseText(oldCase) !== caseText(newCase),
  );
  const oldLayouts = new Set(oldFixture.layout.map(canonicalJson));
  const newLayouts = new Set(newFixture.layout.map(canonicalJson));
  const allOldLayoutsKept = [...oldLayouts].every((item) => newLayouts.has(item));
  const rowsEqual =
    canonicalJson(oldFixture.rows) === canonicalJson(newFixture.rows);
  const added = [...newByKey.keys()].filter((k) => !oldByKey.has(k)).length;
  const removed = [...oldByKey.keys()].filter((k) => !newByKey.has(k)).length;

  const summary =
    `${name}  layout ${oldLayouts.size}/${newLayouts.size}${allOldLayoutsKept ? "" : " (old ones gone)"}  ` +
    `rows ${rowsEqual ? "same" : "DIFFER"}  ` +
    `draw ${oldByKey.size}/${newByKey.size} changed ${changed.length} ` +
    `(text ${retext.length}, spans only ${changed.length - retext.length}) ` +
    `added ${added} removed ${removed}`;

  const detailLines = retext.slice(0, show).flatMap(({ key, oldCase, newCase }) => [
    `  case ${key}`,
    `    old ${JSON.stringify(caseText(oldCase))}`,
    `    new ${JSON.stringify(caseText(newCase))}`,
  ]);

  return [summary, ...detailLines];
};

const HELP_TEXT = [
  "usage: diff-grid-fixtures.ts [-h] [--show N] [base] [files ...]",
  "",
  "Say how the grid fixtures changed since a commit, case by case.",
  "",
  "positional arguments:",
  "  base        the commit to compare with (default: HEAD)",
  `  files       fixture names in ${GRID} (default: all)`,
  "",
  "options:",
  "  -h, --help  show this help message and exit",
  "  --show N    print the text of the first N cases whose text changed, per file (default: 3)",
].join("\n") + "\n";

/** Parse CLI arguments purely. */
export const parseArgs = (argv: readonly string[]): ParseResult<DiffArgs> => {
  if (argv.includes("-h") || argv.includes("--help")) {
    return { kind: "help", text: HELP_TEXT };
  }
  const initial: {
    readonly positionals: readonly string[];
    readonly show: number;
    readonly expectShow: boolean;
    readonly error: string | null;
  } = { positionals: [], show: 3, expectShow: false, error: null };

  const parsed = argv.reduce((acc, token) => {
    if (acc.error !== null) return acc;
    if (acc.expectShow) {
      const n = Number(token);
      return Number.isInteger(n) && n >= 0
        ? { ...acc, show: n, expectShow: false }
        : { ...acc, error: `diff-grid-fixtures: invalid --show value: ${token}`, expectShow: false };
    }
    if (token === "--show") return { ...acc, expectShow: true };
    if (token.startsWith("--show=")) {
      const raw = token.slice("--show=".length);
      const n = Number(raw);
      return Number.isInteger(n) && n >= 0
        ? { ...acc, show: n }
        : { ...acc, error: `diff-grid-fixtures: invalid --show value: ${raw}` };
    }
    if (token.startsWith("-")) {
      return { ...acc, error: `diff-grid-fixtures: unrecognized argument: ${token}` };
    }
    return { ...acc, positionals: [...acc.positionals, token] };
  }, initial);

  if (parsed.error !== null) {
    return { kind: "error", message: `${parsed.error}\n` };
  }
  if (parsed.expectShow) {
    return { kind: "error", message: "diff-grid-fixtures: missing value for --show\n" };
  }
  const base = parsed.positionals[0] ?? "HEAD";
  const files = parsed.positionals.slice(1);
  return { kind: "ok", value: { base, files, show: parsed.show } };
};

const readFixtureAt = (base: string, name: string): GridFixture | null => {
  const res = spawnSync(
    "git",
    ["-C", REPO, "show", `${base}:${GRID}/${name}`],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  return res.status === 0
    ? (JSON.parse(res.stdout) as GridFixture)
    : null;
};

const listGridFixtures = (): readonly string[] => {
  const dir = path.join(REPO, GRID);
  return fs.existsSync(dir)
    ? fs
      .readdirSync(dir)
      .filter((name) => name.endsWith(".json"))
      .toSorted()
    : [];
};

/** CLI entry point. */
export const main = (argv: readonly string[] = process.argv.slice(2)): number => {
  const parsed = parseArgs(argv);
  switch (parsed.kind) {
    case "help":
      process.stdout.write(parsed.text);
      return 0;
    case "error":
      process.stderr.write(parsed.message);
      return 2;
    case "ok": {
      const opts = parsed.value;
      const names = opts.files.length > 0 ? opts.files : listGridFixtures();
      if (names.length === 0) {
        process.stderr.write(`diff-grid-fixtures: no fixtures in ${GRID}\n`);
        return 1;
      }
      const lines = names.flatMap((name) => {
        const oldFixture = readFixtureAt(opts.base, name);
        if (oldFixture === null) {
          return [`${name} not at ${opts.base}`];
        }
        const currentFixture = JSON.parse(
          fs.readFileSync(path.join(REPO, GRID, name), "utf8"),
        ) as GridFixture;
        return formatComparison(
          name,
          opts.base,
          oldFixture,
          currentFixture,
          opts.show,
        );
      });
      process.stdout.write(`${lines.join("\n")}\n`);
      return 0;
    }
    default: {
      const exhaustive: never = parsed;
      return exhaustive;
    }
  }
};

const isDirectRun =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  process.exitCode = main();
}
