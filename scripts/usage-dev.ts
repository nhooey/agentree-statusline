#!/usr/bin/env node
/**
 * usage-dev: the commands this repository is built, tested and changed with.
 *
 *   usage-dev test                      # every suite (tests/all.sh)
 *   usage-dev test node typecheck       # the suites named
 *   usage-dev option-docs               # rewrite docs/options.md's table
 *   usage-dev figures FILE --cols 160   # draw a figures document
 *   usage-dev --list                    # every command, one line each
 *
 * Each command runs one or more scripts under tests/, scripts/ or
 * plugins/agentree-statusline/scripts/ from the repository root (or
 * plugins/agentree-statusline/), handing the words after the command to
 * them unchanged, so a script's own options work here as they do there:
 * `usage-dev figures -- --help` prints draw-figures.ts's help. A command of
 * several steps stops at the first that fails.
 *
 * Exit status: the failing step's own status (tests/all.sh's is the number of
 * suites that failed), 0 when every step passed, 2 for a usage error, and 127
 * when a step's program is not on PATH.
 */
import { spawnSync } from "node:child_process";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.dirname(
  path.dirname(path.resolve(fileURLToPath(import.meta.url))),
);

export type Step = {
  readonly cwd: string;
  readonly argv: readonly string[];
  readonly rest: boolean;
};

export type PlannedStep = {
  readonly cwd: string;
  readonly argv: readonly string[];
};

export type CommandSpec = {
  readonly category: string;
  readonly help: string;
  readonly steps: readonly Step[];
};

export type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export type SplitArgs = {
  readonly own: readonly string[];
  readonly command: string | null;
  readonly rest: readonly string[];
};

export type PlanError =
  | { readonly kind: "unknown-command"; readonly command: string }
  | { readonly kind: "unexpected-args"; readonly command: string };

export type ParsedInvocation =
  | { readonly kind: "help"; readonly text: string }
  | { readonly kind: "list"; readonly text: string }
  | { readonly kind: "dry-run"; readonly text: string }
  | { readonly kind: "run"; readonly steps: readonly PlannedStep[] }
  | { readonly kind: "usage-error"; readonly message: string };

const step = (
  argv: readonly string[],
  cwd = ".",
  rest = true,
): Step => ({ cwd, argv, rest });

// name -> { category, help, steps }. The order is the --list order,
// grouped by category as the dev shell's menu is.
export const COMMANDS: Readonly<Record<string, CommandSpec>> = {
  // test
  test: {
    category: "test",
    help: "run every suite, or those named; --repeat N, --skip A,B",
    steps: [step(["bash", "tests/all.sh"])],
  },
  stress: {
    category: "test",
    help:
      "rerun suites under CPU load and count failures; [--runs N] [--jobs J] [--burn B] [SUITE...]",
    steps: [step(["bash", "scripts/stress-suites.sh"])],
  },
  typecheck: {
    category: "test",
    help: "type-check the plugin",
    steps: [
      step(["npm", "run", "-s", "typecheck"], "plugins/agentree-statusline", false),
    ],
  },
  exports: {
    category: "test",
    help: "check that every plugin export is imported somewhere",
    steps: [
      step(["node", "plugins/agentree-statusline/scripts/check-exports.ts"], ".", false),
    ],
  },
  "plugin-node-test": {
    category: "test",
    help: "run the plugin's node --test suites (tests/unit/*.test.ts)",
    steps: [
      step(
        ["node", "--test", "tests/unit/*.test.ts"],
        "plugins/agentree-statusline",
        false,
      ),
    ],
  },
  "plugin-test": {
    category: "test",
    help: "validate the plugin and run its harness tests; needs the claude CLI",
    steps: [
      step(["npm", "run", "-s", "test:plugin"], "plugins/agentree-statusline", false),
    ],
  },
  // manual: what CI cannot run
  folds: {
    category: "manual",
    help:
      "break the transcript folds over ~/.claude/projects; [--largest N] [--seed S] [FILE...]",
    steps: [step(["node", "plugins/agentree-statusline/scripts/check-fold.ts"])],
  },
  "window-costs": {
    category: "manual",
    help:
      "time the window-cost scan over ~/.claude/projects, cold and cached; [--runs N]",
    steps: [
      step(["node", "plugins/agentree-statusline/scripts/time-window-costs.ts"]),
    ],
  },
  "probe-advance": {
    category: "manual",
    help: "measure each glyph's cursor advance in this terminal; needs a real tty",
    steps: [step(["bash", "tests/probe-advance.sh"])],
  },
  // generate
  "option-docs": {
    category: "generate",
    help:
      "rewrite docs/options.md's option table from plugins/agentree-statusline/src/options_spec.ts",
    steps: [
      step(["node", "plugins/agentree-statusline/scripts/gen-option-docs.ts"], ".", false),
    ],
  },
  fixtures: {
    category: "generate",
    help:
      "regenerate the configuration cases and the fold saves under tests/fixtures/",
    steps: [
      step(["node", "plugins/agentree-statusline/scripts/gen-config-cases.ts"]),
      step(["node", "plugins/agentree-statusline/scripts/gen-fold-saves.ts"]),
    ],
  },
  "grid-cases": {
    category: "generate",
    help: "regenerate tests/fixtures/grid from the TypeScript grid",
    steps: [
      step(["node", "plugins/agentree-statusline/scripts/gen-grid-cases.ts"]),
    ],
  },
  "row-cases": {
    category: "generate",
    help: "regenerate the plugin's row cases",
    steps: [
      step(["node", "plugins/agentree-statusline/scripts/gen-row-cases.ts"]),
    ],
  },
  "plugin-fixtures": {
    category: "generate",
    help:
      "regenerate tests/integration/fixtures.gen.ts for the harness tests",
    steps: [
      step(
        ["node", "scripts/gen-plugin-fixtures.ts"],
        "plugins/agentree-statusline",
      ),
    ],
  },
  // look
  "diff-grid": {
    category: "look",
    help:
      "say how tests/fixtures/grid changed since a commit; [BASE] [FILE...] [--show N]",
    steps: [step(["node", "scripts/diff-grid-fixtures.ts"])],
  },
  figures: {
    category: "look",
    help: "draw a figures document as the plugin's rows; FILE [--cols N]",
    steps: [
      step(["node", "plugins/agentree-statusline/scripts/draw-figures.ts"]),
    ],
  },
  mockup: {
    category: "look",
    help: "draw the layout inside a mocked Claude Code screen; [--cols N] ...",
    steps: [
      step(["node", "plugins/agentree-statusline/scripts/layout-mockup.ts"]),
    ],
  },
  palette: {
    category: "look",
    help: "draw the two colour sets side by side; [--old REV] [--nearest N]",
    steps: [step(["node", "scripts/palette-review.ts"])],
  },
  // update
  "npm-lock": {
    category: "update",
    help:
      "re-resolve plugins/agentree-statusline/package-lock.json from plugins/agentree-statusline/package.json",
    steps: [
      step(
        ["npm", "install", "--package-lock-only", "--ignore-scripts"],
        "plugins/agentree-statusline",
      ),
    ],
  },
} as const;

/** Split argv into usage-dev's own leading flags, the command (or null), and
 * the remaining words forwarded verbatim to the command's script(s). */
export const split = (argv: readonly string[]): SplitArgs => {
  const index = argv.findIndex((word) => !word.startsWith("-"));
  return index === -1
    ? { own: argv, command: null, rest: [] }
    : {
      own: argv.slice(0, index),
      command: argv[index],
      rest: argv.slice(index + 1),
    };
};

/** Format every command grouped by category, one line per command. */
export const listing = (): string => {
  const initial: { readonly last: string | null; readonly lines: readonly string[] } = {
    last: null,
    lines: [],
  };
  const { lines } = Object.entries(COMMANDS).reduce(
    (acc, [name, spec]) => {
      const header = spec.category === acc.last
        ? []
        : [...(acc.last === null ? [] : [""]), `[${spec.category}]`];
      return {
        last: spec.category,
        lines: [...acc.lines, ...header, `  ${name.padEnd(16)} ${spec.help}`],
      };
    },
    initial,
  );
  return lines.join("\n");
};

const formatMainHelp = (): string => {
  const commandLines = Object.entries(COMMANDS).map(
    ([name, spec]) => `    ${name.padEnd(18)} ${spec.help}`,
  );
  return [
    "usage: usage-dev [-h] [--list] [-n] COMMAND ...",
    "",
    "The commands this repository is built, tested and changed with. The words",
    "after a command go to the script it runs; `usage-dev COMMAND --help`",
    "describes the command, and `usage-dev COMMAND -- --help` asks its script.",
    "",
    "options:",
    "  -h, --help          show this help message and exit",
    "  --list              print every command and its help, one a line",
    "  -n, --dry-run       print the steps instead of running them",
    "",
    "positional arguments:",
    "  COMMAND",
    ...commandLines,
  ].join("\n") + "\n";
};

const formatCommandHelp = (command: string): Result<string, string> => {
  const spec = Object.hasOwn(COMMANDS, command) ? COMMANDS[command] : undefined;
  if (spec === undefined) {
    return { ok: false, error: `usage-dev: unknown command '${command}'` };
  }
  const takesRest = spec.steps.some((s) => s.rest);
  return {
    ok: true,
    value: [
      `usage: usage-dev ${command}${takesRest ? " [ARGS...]" : ""}`,
      "",
      spec.help,
    ].join("\n") + "\n",
  };
};

/** Compute the ordered (cwd, argv) steps for a command and its trailing words. */
export const plan = (
  command: string,
  args: readonly string[],
): Result<readonly PlannedStep[], PlanError> => {
  if (!Object.hasOwn(COMMANDS, command)) {
    return { ok: false, error: { kind: "unknown-command", command } };
  }
  const spec = COMMANDS[command];
  const forwarded = args[0] === "--" ? args.slice(1) : args;
  const acceptsRest = spec.steps.some((s) => s.rest);
  if (forwarded.length > 0 && !acceptsRest) {
    return { ok: false, error: { kind: "unexpected-args", command } };
  }
  return {
    ok: true,
    value: spec.steps.map((s) => ({
      cwd: s.cwd,
      argv: s.rest ? [...s.argv, ...forwarded] : [...s.argv],
    })),
  };
};

export const formatDryRun = (steps: readonly PlannedStep[]): string =>
  steps.map(({ cwd, argv }) => `(cd ${cwd} && ${argv.join(" ")})`).join("\n") + "\n";

const parseOwnFlags = (
  own: readonly string[],
): Result<
  { readonly help: boolean; readonly list: boolean; readonly dryRun: boolean },
  string
> => {
  const unknown = own.find(
    (flag) => flag !== "-h" && flag !== "--help" && flag !== "--list" && flag !== "-n" && flag !== "--dry-run",
  );
  if (unknown !== undefined) {
    return { ok: false, error: `usage-dev: unrecognized argument: ${unknown}` };
  }
  return {
    ok: true,
    value: {
      help: own.includes("-h") || own.includes("--help"),
      list: own.includes("--list"),
      dryRun: own.includes("-n") || own.includes("--dry-run"),
    },
  };
};

/** Pure CLI interpreter: classifies argv without performing any I/O. */
export const interpret = (argv: readonly string[]): ParsedInvocation => {
  const { own, command, rest } = split(argv);
  const parsedOwn = parseOwnFlags(own);
  if (!parsedOwn.ok) {
    return { kind: "usage-error", message: `${parsedOwn.error}\n` };
  }
  const flags = parsedOwn.value;
  const asksHelp = rest.length === 1 && (rest[0] === "-h" || rest[0] === "--help");

  if (flags.help && command === null) {
    return { kind: "help", text: formatMainHelp() };
  }
  if (flags.list) {
    return { kind: "list", text: `${listing()}\n` };
  }
  if (command === null) {
    return {
      kind: "usage-error",
      message: "usage-dev: error: the following arguments are required: COMMAND\n",
    };
  }
  if (flags.help || asksHelp) {
    const help = formatCommandHelp(command);
    return help.ok
      ? { kind: "help", text: help.value }
      : { kind: "usage-error", message: `${help.error}\n` };
  }
  const planned = plan(command, rest);
  if (!planned.ok) {
    const msg = planned.error.kind === "unknown-command"
      ? `usage-dev: error: invalid choice: '${planned.error.command}'\n`
      : `usage-dev: error: ${planned.error.command} takes no arguments\n`;
    return { kind: "usage-error", message: msg };
  }
  return flags.dryRun
    ? { kind: "dry-run", text: formatDryRun(planned.value) }
    : { kind: "run", steps: planned.value };
};

export type SpawnOutcome = {
  readonly status: number | null;
  readonly error?: NodeJS.ErrnoException;
};

export type RunIo = {
  readonly spawn: (cwd: string, argv: readonly string[]) => SpawnOutcome;
  readonly writeStderr: (text: string) => void;
};

export type MainIo = RunIo & {
  readonly writeStdout: (text: string) => void;
};

const defaultRunIo: RunIo = {
  spawn: (cwd, argv) => {
    const res = spawnSync(argv[0], argv.slice(1), { cwd, stdio: "inherit" });
    return { status: res.status, error: res.error };
  },
  writeStderr: (text) => {
    process.stderr.write(text);
  },
};

const defaultMainIo: MainIo = {
  ...defaultRunIo,
  writeStdout: (text) => {
    process.stdout.write(text);
  },
};

/** Execute planned steps sequentially, stopping on the first non-zero status. */
export const run = (
  steps: readonly PlannedStep[],
  root = ROOT,
  io: RunIo = defaultRunIo,
): number =>
  steps.reduce<number>((acc, s) => {
    if (acc !== 0) return acc;
    const outcome = io.spawn(path.join(root, s.cwd), s.argv);
    if (outcome.error?.code === "ENOENT") {
      io.writeStderr(`usage-dev: ${s.argv[0]}: not on PATH\n`);
      return 127;
    }
    return outcome.status ?? 1;
  }, 0);

/** CLI entry point. */
export const main = (
  argv: readonly string[] = process.argv.slice(2),
  io: MainIo = defaultMainIo,
  root = ROOT,
): number => {
  const result = interpret(argv);
  switch (result.kind) {
    case "help":
    case "list":
    case "dry-run":
      io.writeStdout(result.text);
      return 0;
    case "usage-error":
      io.writeStderr(result.message);
      return 2;
    case "run":
      return run(result.steps, root, io);
    default: {
      const exhaustive: never = result;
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
