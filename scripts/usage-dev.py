#!/usr/bin/env python3
"""usage-dev: the commands this repository is built, tested and changed with.

    usage-dev test                      # every suite (tests/all.sh)
    usage-dev test node typecheck       # the suites named
    usage-dev option-docs               # rewrite docs/options.md's table
    usage-dev figures FILE --cols 160   # draw a figures document
    usage-dev --list                    # every command, one line each

Each command runs one or more scripts under tests/, scripts/ or
plugins/agentree-statusline/scripts/ from the repository root (or
plugins/agentree-statusline/), handing the words after the command to
them unchanged, so a script's own options work here as they do there:
`usage-dev figures -- --help` prints draw-figures.ts's help.  A command of
several steps stops at the first that fails.

Exit status: the failing step's own status (tests/all.sh's is the number of
suites that failed), 0 when every step passed, 2 for a usage error, and 127
when a step's program is not on PATH.

Standard-library Python only, so it runs off the dev shell too:
`python3 scripts/usage-dev.py ...`.
"""
import argparse
import os
import subprocess
import sys
from collections import namedtuple

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# One step: a directory under ROOT and the argv to run in it.  The words
# the user gave after the command are appended to each step marked `rest`.
Step = namedtuple("Step", "cwd argv rest")


def step(argv, cwd=".", rest=True):
    return Step(cwd, tuple(argv), rest)


# name -> (category, one-line help, steps).  The order is the --list order,
# grouped by category as the dev shell's menu is.
COMMANDS = {
    # test
    "test": ("test", "run every suite, or those named; --repeat N, --skip A,B",
             [step(["bash", "tests/all.sh"])]),
    "stress": ("test", "rerun suites under CPU load and count failures; "
               "[--runs N] [--jobs J] [--burn B] [SUITE...]",
               [step(["bash", "scripts/stress-suites.sh"])]),
    "typecheck": ("test", "type-check the plugin",
                  [step(["npm", "run", "-s", "typecheck"],
                        cwd="plugins/agentree-statusline", rest=False)]),
    "exports": ("test", "check that every plugin export is imported somewhere",
                [step(["node", "plugins/agentree-statusline/scripts/check-exports.ts"],
                      rest=False)]),
    "plugin-node-test": ("test", "run the plugin's node --test suites "
                         "(tests/unit/*.test.ts)",
                         [step(["node", "--test", "tests/unit/*.test.ts"],
                               cwd="plugins/agentree-statusline", rest=False)]),
    "plugin-test": ("test", "validate the plugin and run its harness tests; "
                    "needs the claude CLI",
                    [step(["npm", "run", "-s", "test:plugin"],
                          cwd="plugins/agentree-statusline", rest=False)]),
    # manual: what CI cannot run
    "folds": ("manual", "break the transcript folds over ~/.claude/projects; "
              "[--largest N] [--seed S] [FILE...]",
              [step(["node", "plugins/agentree-statusline/scripts/check-fold.ts"])]),
    "window-costs": ("manual", "time the window-cost scan over "
                     "~/.claude/projects, cold and cached; [--runs N]",
                     [step(["node", "plugins/agentree-statusline/scripts/time-window-costs.ts"])]),
    "probe-advance": ("manual", "measure each glyph's cursor advance in "
                      "this terminal; needs a real tty",
                      [step(["bash", "tests/probe-advance.sh"])]),
    # generate
    "option-docs": ("generate", "rewrite docs/options.md's option table "
                    "from plugins/agentree-statusline/src/options_spec.ts",
                    [step(["node", "plugins/agentree-statusline/scripts/gen-option-docs.ts"],
                          rest=False)]),
    "fixtures": ("generate", "regenerate the configuration cases and the "
                 "fold saves under tests/fixtures/",
                 [step(["node", "plugins/agentree-statusline/scripts/gen-config-cases.ts"]),
                  step(["node", "plugins/agentree-statusline/scripts/gen-fold-saves.ts"])]),
    "grid-cases": ("generate", "regenerate tests/fixtures/grid from the "
                   "TypeScript grid",
                   [step(["node", "plugins/agentree-statusline/scripts/gen-grid-cases.ts"])]),
    "row-cases": ("generate", "regenerate the plugin's row cases",
                  [step(["node", "plugins/agentree-statusline/scripts/gen-row-cases.ts"])]),
    "plugin-fixtures": ("generate", "regenerate tests/integration/fixtures.gen.ts "
                        "for the harness tests",
                        [step(["node", "scripts/gen-plugin-fixtures.ts"],
                              cwd="plugins/agentree-statusline")]),
    # look
    "diff-grid": ("look", "say how tests/fixtures/grid changed since a "
                  "commit; [BASE] [FILE...] [--show N]",
                  [step(["python3", "scripts/diff-grid-fixtures.py"])]),
    "figures": ("look", "draw a figures document as the plugin's rows; "
                "FILE [--cols N]",
                [step(["node", "plugins/agentree-statusline/scripts/draw-figures.ts"])]),
    "mockup": ("look", "draw the layout inside a mocked Claude Code "
               "screen; [--cols N] ...",
               [step(["node", "plugins/agentree-statusline/scripts/layout-mockup.ts"])]),
    "palette": ("look", "draw the two colour sets side by side; "
                "[--old REV] [--nearest N]",
                [step(["python3", "scripts/palette-review.py"])]),
    # update
    "npm-lock": ("update", "re-resolve plugins/agentree-statusline/package-lock.json from "
                 "plugins/agentree-statusline/package.json",
                 [step(["npm", "install", "--package-lock-only",
                        "--ignore-scripts"], cwd="plugins/agentree-statusline")]),
}


def parser():
    p = argparse.ArgumentParser(
        prog="usage-dev",
        description="The commands this repository is built, tested and "
        "changed with.  The words after a command go to the script it "
        "runs; `usage-dev COMMAND --help` describes the command, and "
        "`usage-dev COMMAND -- --help` asks its script.",
    )
    p.add_argument("--list", action="store_true",
                   help="print every command and its help, one a line")
    p.add_argument("-n", "--dry-run", action="store_true",
                   help="print the steps instead of running them")
    sub = p.add_subparsers(dest="command", metavar="COMMAND")
    for name, (_, text, steps) in COMMANDS.items():
        rest = any(s.rest for s in steps)
        sub.add_parser(name, help=text, description=text,
                       usage="usage-dev %s%s" % (
                           name, " [ARGS...]" if rest else ""))
    return p


def split(argv):
    """(usage-dev's own options, the command or None, the words after it).

    The words after the command are the script's, options and all, so they
    never reach argparse, which would take `--check` for one of its own."""
    for i, word in enumerate(argv):
        if not word.startswith("-"):
            return argv[:i], word, argv[i + 1:]
    return argv, None, []


def listing():
    lines, last = [], None
    for name, (category, text, _) in COMMANDS.items():
        if category != last:
            if last is not None:
                lines.append("")
            lines.append("[%s]" % category)
            last = category
        lines.append("  %-16s %s" % (name, text))
    return "\n".join(lines)


def plan(command, args):
    """The steps `usage-dev COMMAND ARGS...` runs, as (cwd, argv) pairs."""
    if command not in COMMANDS:
        raise KeyError(command)
    if args and args[0] == "--":
        args = args[1:]
    steps = COMMANDS[command][2]
    if args and not any(s.rest for s in steps):
        raise ValueError("%s takes no arguments" % command)
    return [(s.cwd, list(s.argv) + (list(args) if s.rest else []))
            for s in steps]


def run(steps, root=ROOT):
    for cwd, argv in steps:
        try:
            rc = subprocess.call(argv, cwd=os.path.join(root, cwd))
        except FileNotFoundError:
            print("usage-dev: %s: not on PATH" % argv[0], file=sys.stderr)
            return 127
        if rc != 0:
            return rc
    return 0


def main(argv=None):
    argv = sys.argv[1:] if argv is None else list(argv)
    own, command, rest = split(argv)
    p = parser()
    asks_help = rest in (["-h"], ["--help"])
    ns = p.parse_args(own + ([command] if command else [])
                      + (rest if asks_help else []))
    if ns.list:
        print(listing())
        return 0
    if command is None:
        p.print_help(sys.stderr)
        return 2
    try:
        steps = plan(command, rest)
    except ValueError as e:
        p.error(str(e))
    if ns.dry_run:
        for cwd, args in steps:
            print("(cd %s && %s)" % (cwd, " ".join(args)))
        return 0
    return run(steps)


if __name__ == "__main__":
    sys.exit(main())
