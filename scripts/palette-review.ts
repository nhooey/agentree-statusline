#!/usr/bin/env node
/**
 * Draw plugins/agentree-statusline/src/spec.ts's two colour sets side by side,
 * to review them by eye in a true-colour terminal.
 *
 *   node scripts/palette-review.ts > review.ansi          # this tree's sets
 *   node scripts/palette-review.ts --old origin/master    # beside a revision's
 *   node scripts/palette-review.ts --nearest 4
 *
 * One row per colour: its name, its true value, its 256 value with its palette
 * index, what Claude Code would draw the true value as at 256 colours if left
 * to round it (chalk's rgbToAnsi256 on the xterm palette), and the role its
 * comment gives. Each cell shows a swatch block, "841k", and faint "98٪" with
 * the faint text's contrast on black; a colour a dim figure takes is marked `*`
 * and must clear FAINT_FLOOR.
 */
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import * as spec from "../plugins/agentree-statusline/src/spec.ts";

export type Rgb = readonly [number, number, number];

export type ColourEntry = {
  readonly name: string;
  readonly rgb256: Rgb;
  readonly rgbTrue: Rgb;
  readonly alias: string | null;
  readonly role: string;
};

export type PaletteArgs = {
  readonly oldRev: string | null;
  readonly nearestCount: number;
  readonly noDrawings: boolean;
};

export type ParseResult<T> =
  | { readonly kind: "ok"; readonly value: T }
  | { readonly kind: "help"; readonly text: string }
  | { readonly kind: "error"; readonly message: string };

const REPO = path.dirname(
  path.dirname(path.resolve(fileURLToPath(import.meta.url))),
);
const LAYOUT = "plugins/agentree-statusline/src/spec.ts";
const RESET = "\x1b[0m";

// The 256-colour palette as Claude Code's renderer rounds to it.
export const CUBE = [0, 95, 135, 175, 215, 255] as const;

/** The index Claude Code's renderer gives rgb under 256 colours. */
export const ansi256 = ([r, g, b]: Rgb): number => {
  if (r === g && g === b) {
    if (r < 8) return 16;
    if (r > 248) return 231;
    return Math.round(((r - 8) / 247) * 24) + 232;
  }
  return (
    16 +
    36 * Math.round((r / 255) * 5) +
    6 * Math.round((g / 255) * 5) +
    Math.round((b / 255) * 5)
  );
};

/** The colour the terminal draws for a 256-colour index from 16 up. */
export const xterm = (index: number): Rgb => {
  if (index >= 232) {
    const v = 8 + 10 * (index - 232);
    return [v, v, v];
  }
  const k = index - 16;
  return [
    CUBE[Math.floor(k / 36)],
    CUBE[Math.floor(k / 6) % 6],
    CUBE[k % 6],
  ];
};

// The entries that come back as themselves, by index.
export const PALETTE: readonly number[] = Array.from(
  { length: 240 },
  (_, k) => k + 16,
).filter((i) => ansi256(xterm(i)) === i);

export const linear = (channel: number): number => {
  const v = channel / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};

/** CIE L*a*b* (D65) of an sRGB colour. */
export const lab = ([rc, gc, bc]: Rgb): Rgb => {
  const r = linear(rc);
  const g = linear(gc);
  const b = linear(bc);
  const x = (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047;
  const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const z = (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883;
  const f = (t: number): number =>
    t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
  return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
};

/** CIE76 distance between two sRGB colours. */
export const deltaE = (a: Rgb, b: Rgb): number => {
  const [la, aa, ba] = lab(a);
  const [lb, ab, bb] = lab(b);
  return Math.hypot(la - lb, aa - ab, ba - bb);
};

/** The single palette index closest to rgb. */
export const nearest = (rgb: Rgb): number =>
  PALETTE.reduce((best, i) =>
    deltaE(rgb, xterm(i)) < deltaE(rgb, xterm(best)) ? i : best,
  );

/** The n palette indices closest to rgb, nearest first. */
export const nearestN = (rgb: Rgb, n = 1): readonly number[] =>
  PALETTE.toSorted(
    (a, b) => deltaE(rgb, xterm(a)) - deltaE(rgb, xterm(b)),
  ).slice(0, n);

const luminance = ([rc, gc, bc]: Rgb): number =>
  0.2126 * linear(rc) + 0.7152 * linear(gc) + 0.0722 * linear(bc);

/** WCAG contrast ratio of two sRGB colours. */
export const contrast = (a: Rgb, b: Rgb): number => {
  const la = luminance(a);
  const lb = luminance(b);
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
};

/** rgb as a terminal draws it faint on black. */
export const faint = ([r, g, b]: Rgb): Rgb => [r >> 1, g >> 1, b >> 1];

// Every name a dimmed figure is drawn in, aliases included: the ramps' faint
// levels (grade), the mag_dim callers, cache_color's green tier, and the share
// columns. Shared with plugins/agentree-statusline/tests/unit/spec.test.ts.
export const DIMMED = [
  "F_GRN",
  "F_AMB",
  "F_RED",
  "F_TUP",
  "F_RATE",
  "F_TDN",
  "F_YEL",
  "F_PNK",
  "F_CRM",
  "F_PRW",
  "F_ETA",
  "F_LIM_SESS",
  "F_LIM_WEEK",
  "F_SHARE",
] as const;

export const DIMMED_SET: ReadonlySet<string> = new Set(DIMMED);
export const FAINT_FLOOR = 2.3;

const HEX_RE = /^#?([0-9a-f]{6})$/;

/** Parse `#rrggbb` or `rrggbb` into an Rgb tuple. */
export const rgbOf = (hex: string): Rgb => {
  const m = HEX_RE.exec(hex);
  if (m === null) {
    throw new Error(`Invalid 6-digit hex colour: ${hex}`);
  }
  const digits = m[1];
  return [
    parseInt(digits.slice(0, 2), 16),
    parseInt(digits.slice(2, 4), 16),
    parseInt(digits.slice(4, 6), 16),
  ];
};

/** Format an Rgb tuple as lowercase `#rrggbb`. */
export const hexOfRgb = ([r, g, b]: Rgb): string =>
  `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;

type FixedRef = {
  readonly label: string;
  readonly rgb256: Rgb;
  readonly rgbTrue: Rgb;
};

// Claude Code's default dark theme's user-message background, which B_MSG sits
// against in the transcript.
const PROMPT_BG: FixedRef = {
  label: "prompt background",
  rgb256: [0, 0, 95],
  rgbTrue: [0, 0, 95],
};

// Roles a reader compares, so their colours must stay apart.
const PAIRS: readonly (readonly [string | FixedRef, string | FixedRef])[] = [
  ["F_LIM_SESS", "F_LIM_WEEK"],
  ["F_CHAT_U", "F_CHAT_B"],
  ["F_CHAT_U", "F_CRM"],
  ["F_CHAT_B", "F_SUM"],
  ["B_DRK", "B_MSG"],
  ["B_MSG", PROMPT_BG],
  ["F_PRW", "F_ETA"],
  ["F_PRW", "F_BLU"],
  ["F_BLU", "F_BLU2"],
  ["F_BLU", "F_PROJ"],
  ["F_RED", "F_OVER"],
  ["F_AMB", "F_YEL"],
  ["F_PNK", "F_PNK2"],
  ["F_PNK", "F_TDN"],
  ["F_TUP", "F_CYN"],
  ["F_TUP", "F_RATE"],
  ["F_GRN", "F_RATE"],
  ["F_PUR", "F_ETA"],
  ["F_PUR", "F_PRW"],
  ["F_PNK", "F_ETA"],
  ["F_BLU2", "F_CYN"],
  ["F_PROJ", "F_TDN"],
  ["F_CRM", "F_TUP"],
  ["F_GRN", "F_AMB"],
  ["F_RED", "F_PROJ"],
];

const LEVELS: readonly {
  readonly label: string;
  readonly env: Readonly<Record<string, string>>;
}[] = [
  {
    label: "true colour",
    env: { TERM: "xterm-256color", COLORTERM: "truecolor" },
  },
  {
    label: "256 colours",
    env: { TERM: "xterm-256color" },
  },
];

const DRAWINGS: readonly {
  readonly label: string;
  readonly argv: readonly string[];
}[] = [
  {
    label: "the band, 01-baseline at 196",
    argv: [
      "node",
      "plugins/agentree-statusline/scripts/draw-figures.ts",
      "tests/fixtures/figures/status/01-baseline.json",
      "--cols",
      "196",
    ],
  },
  {
    label: "the receipt, 01-plain at 150",
    argv: [
      "node",
      "plugins/agentree-statusline/scripts/draw-figures.ts",
      "tests/fixtures/figures/cost/01-plain.json",
      "--cols",
      "150",
    ],
  },
];

const COLOUR_DECL_RE =
  /^export const ([FB]_\w+) = (?:"#([0-9a-f]{6})"|([FB]_\w+));\s*(?:\/\/\s*(.*))?$/;
const TRUE_DECL_RE = /^  "([FB]_\w+)": "#([0-9a-f]{6})",$/;

type SpecAnnotation = {
  readonly alias: string | null;
  readonly role: string;
};

/** Extract inline alias targets and role comments from spec.ts source text. */
export const parseSpecAnnotations = (
  sourceText: string,
): ReadonlyMap<string, SpecAnnotation> =>
  new Map(
    sourceText
      .split(/\r?\n/)
      .flatMap((line) => {
        const m = COLOUR_DECL_RE.exec(line);
        if (m === null) return [];
        const [, name, , alias, role] = m;
        return [[name, { alias: alias ?? null, role: (role ?? "").trim() }] as const];
      }),
  );

/** Build the current palette directly from imported `spec` constants plus
 * optional inline role/alias comments from spec.ts source text. */
export const currentColours = (
  sourceText: string,
): readonly ColourEntry[] => {
  const annotations = parseSpecAnnotations(sourceText);
  const specExports = spec as Readonly<Record<string, unknown>>;
  return Object.keys(spec.TRUE_COLOURS).flatMap((name) => {
    const raw256 = specExports[name];
    const rawTrue = spec.TRUE_COLOURS[name];
    if (typeof raw256 !== "string" || typeof rawTrue !== "string") return [];
    const meta = annotations.get(name);
    return [{
      name,
      rgb256: rgbOf(raw256),
      rgbTrue: rgbOf(rawTrue),
      alias: meta?.alias ?? null,
      role: meta?.role ?? "",
    }];
  });
};

/** Parse a historical revision's spec.ts text (for `--old REV`). */
export const parseSpecColours = (
  sourceText: string,
): ReadonlyMap<string, ColourEntry> => {
  const lines = sourceText.split(/\r?\n/);
  const trues = new Map<string, Rgb>(
    lines.flatMap((line) => {
      const m = TRUE_DECL_RE.exec(line);
      return m === null ? [] : [[m[1], rgbOf(m[2])] as const];
    }),
  );
  return lines.reduce<ReadonlyMap<string, ColourEntry>>((acc, line) => {
    const m = COLOUR_DECL_RE.exec(line);
    if (m === null) return acc;
    const [, name, hex6, alias, role] = m;
    const rgb256 = alias !== undefined
      ? (acc.get(alias)?.rgb256 ?? rgbOf("000000"))
      : rgbOf(hex6);
    const entry: ColourEntry = {
      name,
      rgb256,
      rgbTrue: trues.get(name) ?? rgb256,
      alias: alias ?? null,
      role: (role ?? "").trim(),
    };
    return new Map([...acc, [name, entry]]);
  }, new Map());
};

const padNum = (n: number, width: number): string => String(n).padStart(width);
const faintRatio = (rgb: Rgb): number => contrast(faint(rgb), [0, 0, 0]);

const swatch = ([r, g, b]: Rgb, name: string): string => {
  if (name.startsWith("B_")) {
    return `\x1b[48;2;${r};${g};${b}m\x1b[38;2;255;255;255m 841k 98٪ ${RESET}`;
  }
  const fg = `38;2;${r};${g};${b}`;
  return `\x1b[${fg}m██ 841k\x1b[0m \x1b[2;${fg}m98٪${RESET}`;
};

const cell = (rgb: Rgb, name: string, index: number | null = null): string => {
  const rgbTag = `${padNum(rgb[0], 3)},${padNum(rgb[1], 3)},${padNum(rgb[2], 3)}`;
  const idxTag = index === null ? "" : ` ${padNum(index, 3)}`;
  const faintTag = name.startsWith("F_")
    ? ` ${faintRatio(rgb).toFixed(2).padStart(4)}`
    : "";
  return `${swatch(rgb, name)} ${rgbTag}${idxTag}${faintTag}`;
};

const refName = (item: string | FixedRef): string =>
  typeof item === "string" ? item : item.label;

const resolveRef = (
  item: string | FixedRef,
  byName: ReadonlyMap<string, ColourEntry>,
): { readonly rgb256: Rgb; readonly rgbTrue: Rgb } => {
  if (typeof item !== "string") {
    return { rgb256: item.rgb256, rgbTrue: item.rgbTrue };
  }
  const hit = byName.get(item);
  if (hit === undefined) {
    throw new Error(`Unknown colour in PAIRS: ${item}`);
  }
  return { rgb256: hit.rgb256, rgbTrue: hit.rgbTrue };
};

export type RenderedDrawing = {
  readonly label: string;
  readonly level: string;
  readonly output: string;
};

/** Pure renderer producing the full ANSI palette review output. */
export const formatReview = (
  entries: readonly ColourEntry[],
  options: {
    readonly oldRev: string | null;
    readonly oldByName: ReadonlyMap<string, ColourEntry> | null;
    readonly nearestCount: number;
    readonly drawings: readonly RenderedDrawing[];
  },
): string => {
  const byName = new Map(entries.map((e) => [e.name, e] as const));
  const oldCol = options.oldByName !== null && options.oldRev !== null
    ? ` | ${options.oldRev}'s 256`
    : "";

  const headerLines = [
    `\x1b[1mThe two colour sets\x1b[0m   (true | 256 + index | the true value as chalk rounds it at 256${oldCol}; each: block, text, faint text, faint contrast on black; * a dim figure takes it, floor ${FAINT_FLOOR.toFixed(1)})`,
    "",
  ];

  const colourLines = entries.flatMap((entry) => {
    const idx = ansi256(entry.rgb256);
    const rounded = xterm(ansi256(entry.rgbTrue));
    const mark = DIMMED_SET.has(entry.name) ? "*" : " ";
    const oldPart = options.oldByName !== null
      ? ` | ${cell((options.oldByName.get(entry.name) ?? entry).rgb256, entry.name)}`
      : "";
    const note = entry.alias !== null ? `= ${entry.alias}` : entry.role;
    const baseLine =
      `${entry.name.padEnd(10)}${mark} ${cell(entry.rgbTrue, entry.name)} | ${cell(entry.rgb256, entry.name, idx)} | ${cell(rounded, entry.name)}${oldPart}  ${note}`;
    const nearestLine = options.nearestCount > 0
      ? [
        `${"".padEnd(11)} nearest: ${nearestN(entry.rgbTrue, options.nearestCount)
          .map(
            (i) =>
              `${padNum(i, 3)} ${cell(xterm(i), entry.name)} ΔE ${deltaE(entry.rgbTrue, xterm(i)).toFixed(1)}`,
          )
          .join("  ")}`,
      ]
      : [];
    return [baseLine, ...nearestLine];
  });

  const pairLines = [
    "",
    "\x1b[1mPairs that must stay apart\x1b[0m   (ΔE true, 256)",
    "",
    ...PAIRS.map(([a, b]) => {
      const pa = resolveRef(a, byName);
      const pb = resolveRef(b, byName);
      const na = refName(a);
      const nb = refName(b);
      return `${na.padEnd(10)} ${nb.padEnd(17)} ${deltaE(pa.rgbTrue, pb.rgbTrue).toFixed(1).padStart(5)} ${deltaE(pa.rgb256, pb.rgb256).toFixed(1).padStart(5)}  ${cell(pa.rgbTrue, na)}  ${cell(pb.rgbTrue, nb)}  |  ${cell(pa.rgb256, na)}  ${cell(pb.rgb256, nb)}`;
    }),
  ];

  const grouped256 = entries
    .filter((e) => e.alias === null)
    .reduce<ReadonlyMap<string, readonly string[]>>((acc, e) => {
      const key = hexOfRgb(e.rgb256);
      const prev = acc.get(key) ?? [];
      return new Map([...acc, [key, [...prev, e.name]]]);
    }, new Map());

  const sharedGroups = [...grouped256.values()]
    .filter((names) => names.length > 1)
    .map((names) => names.join(" "))
    .join("; ");

  const sharedLines = [
    "",
    `\x1b[1mNames sharing one 256 entry\x1b[0m (same_as aside): ${sharedGroups || "none"}`,
  ];

  const drawingLines = options.drawings.flatMap((d) => [
    "",
    `\x1b[1m${d.label}, at ${d.level}\x1b[0m`,
    "",
    d.output.replace(/\n+$/, ""),
  ]);

  return [
    ...headerLines,
    ...colourLines,
    ...pairLines,
    ...sharedLines,
    ...drawingLines,
  ].join("\n") + "\n";
};

const HELP_TEXT = [
  "usage: palette-review.ts [-h] [--old REV] [--nearest N] [--no-drawings]",
  "",
  "Draw plugins/agentree-statusline/src/spec.ts's two colour sets side by side,",
  "to review them by eye in a true-colour terminal.",
  "",
  "options:",
  "  -h, --help      show this help message and exit",
  "  --old REV       also show a revision's 256 value",
  "  --nearest N     list the N palette entries nearest each true value",
  "  --no-drawings   leave out the real rows",
].join("\n") + "\n";

/** Parse CLI arguments purely. */
export const parseArgs = (
  argv: readonly string[],
): ParseResult<PaletteArgs> => {
  if (argv.includes("-h") || argv.includes("--help")) {
    return { kind: "help", text: HELP_TEXT };
  }
  const initial: {
    readonly state: PaletteArgs;
    readonly expect: "old" | "nearest" | null;
    readonly error: string | null;
  } = {
    state: { oldRev: null, nearestCount: 0, noDrawings: false },
    expect: null,
    error: null,
  };
  const parsed = argv.reduce((acc, token) => {
    if (acc.error !== null) return acc;
    if (acc.expect === "old") {
      return { ...acc, state: { ...acc.state, oldRev: token }, expect: null };
    }
    if (acc.expect === "nearest") {
      const n = Number(token);
      return Number.isInteger(n) && n >= 0
        ? { ...acc, state: { ...acc.state, nearestCount: n }, expect: null }
        : { ...acc, error: `palette-review: invalid --nearest value: ${token}`, expect: null };
    }
    if (token === "--old") return { ...acc, expect: "old" as const };
    if (token.startsWith("--old=")) {
      return {
        ...acc,
        state: { ...acc.state, oldRev: token.slice("--old=".length) },
      };
    }
    if (token === "--nearest") return { ...acc, expect: "nearest" as const };
    if (token.startsWith("--nearest=")) {
      const raw = token.slice("--nearest=".length);
      const n = Number(raw);
      return Number.isInteger(n) && n >= 0
        ? { ...acc, state: { ...acc.state, nearestCount: n } }
        : { ...acc, error: `palette-review: invalid --nearest value: ${raw}` };
    }
    if (token === "--no-drawings") {
      return { ...acc, state: { ...acc.state, noDrawings: true } };
    }
    return { ...acc, error: `palette-review: unrecognized argument: ${token}` };
  }, initial);

  if (parsed.error !== null) {
    return { kind: "error", message: `${parsed.error}\n` };
  }
  if (parsed.expect !== null) {
    return {
      kind: "error",
      message: `palette-review: missing value for --${parsed.expect}\n`,
    };
  }
  return { kind: "ok", value: parsed.state };
};

const STRIP_ENV_KEYS: ReadonlySet<string> = new Set([
  "TMUX",
  "TERM_PROGRAM",
  "FORCE_COLOR",
  "NO_COLOR",
  "COLORTERM",
  "TERM_PROGRAM_VERSION",
  "CLAUDE_CODE_TMUX_TRUECOLOR",
]);

const runDrawing = (
  argv: readonly string[],
  envOverride: Readonly<Record<string, string>>,
): string => {
  const cleanEnv = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !STRIP_ENV_KEYS.has(k)),
  );
  const res = spawnSync(argv[0], argv.slice(1), {
    cwd: REPO,
    encoding: "utf8",
    env: { ...cleanEnv, ...envOverride },
    maxBuffer: 16 * 1024 * 1024,
  });
  const stdout = res.stdout ?? "";
  const stderr = res.stderr ?? "";
  return res.status === 0 ? stdout : stdout + stderr;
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
      const specSource = fs.readFileSync(path.join(REPO, LAYOUT), "utf8");
      const entries = currentColours(specSource);
      const oldByName = opts.oldRev === null
        ? null
        : parseSpecColours(
          execFileSync("git", ["show", `${opts.oldRev}:${LAYOUT}`], {
            cwd: REPO,
            encoding: "utf8",
            maxBuffer: 16 * 1024 * 1024,
          }),
        );
      const drawings: readonly RenderedDrawing[] = opts.noDrawings
        ? []
        : DRAWINGS.flatMap((d) =>
          LEVELS.map((lv) => ({
            label: d.label,
            level: lv.label,
            output: runDrawing(d.argv, lv.env),
          })),
        );
      process.stdout.write(
        formatReview(entries, {
          oldRev: opts.oldRev,
          oldByName,
          nearestCount: opts.nearestCount,
          drawings,
        }),
      );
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
