// Tests for scripts/usage-dev.ts, scripts/diff-grid-fixtures.ts, and
// scripts/palette-review.ts.
//
// Nothing here runs a command's real scripts: usage-dev's steps are checked
// as data, and `run` against stand-in programs in a scratch directory.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as dev from "../scripts/usage-dev.ts";
import * as diffGrid from "../scripts/diff-grid-fixtures.ts";
import * as palette from "../scripts/palette-review.ts";

const writeExecutable = (filePath: string, text: string): void => {
  // macOS checks every new executable on its first run in one daemon shared
  // across the machine; paying that once here keeps timing tests deterministic.
  fs.writeFileSync(filePath, text, "utf8");
  fs.chmodSync(filePath, 0o700);
  spawnSync(filePath, [], { stdio: "ignore" });
};

const invokeMain = (
  ...argv: readonly string[]
): { readonly rc: number; readonly out: string; readonly err: string } => {
  const outChunks: string[] = [];
  const errChunks: string[] = [];
  const rc = dev.main(argv, {
    spawn: () => ({ status: 0 }),
    writeStdout: (text) => {
      outChunks.push(text);
    },
    writeStderr: (text) => {
      errChunks.push(text);
    },
  });
  return { rc, out: outChunks.join(""), err: errChunks.join("") };
};

const escapeRegex = (s: string): string =>
  s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

describe("split", () => {
  test("options before the command are its own", () => {
    assert.deepEqual(dev.split(["-n", "figures", "--cols"]), {
      own: ["-n"],
      command: "figures",
      rest: ["--cols"],
    });
  });

  test("no command", () => {
    assert.deepEqual(dev.split(["--list"]), {
      own: ["--list"],
      command: null,
      rest: [],
    });
    assert.deepEqual(dev.split([]), {
      own: [],
      command: null,
      rest: [],
    });
  });

  test("words after the command are left whole", () => {
    assert.deepEqual(dev.split(["test", "--repeat", "3", "-n"]), {
      own: [],
      command: "test",
      rest: ["--repeat", "3", "-n"],
    });
  });
});

describe("plan", () => {
  test("words go to the script", () => {
    assert.deepEqual(dev.plan("figures", ["f.json", "--cols", "160"]), {
      ok: true,
      value: [
        {
          cwd: ".",
          argv: [
            "node",
            "plugins/agentree-statusline/scripts/draw-figures.ts",
            "f.json",
            "--cols",
            "160",
          ],
        },
      ],
    });
  });

  test("a leading double dash is dropped", () => {
    assert.deepEqual(dev.plan("figures", ["--", "--help"]), {
      ok: true,
      value: [
        {
          cwd: ".",
          argv: [
            "node",
            "plugins/agentree-statusline/scripts/draw-figures.ts",
            "--help",
          ],
        },
      ],
    });
  });

  test("every step of a command gets the words", () => {
    assert.deepEqual(dev.plan("fixtures", ["--help"]), {
      ok: true,
      value: [
        {
          cwd: ".",
          argv: [
            "node",
            "plugins/agentree-statusline/scripts/gen-config-cases.ts",
            "--help",
          ],
        },
        {
          cwd: ".",
          argv: [
            "node",
            "plugins/agentree-statusline/scripts/gen-fold-saves.ts",
            "--help",
          ],
        },
      ],
    });
  });

  test("a command with no arguments refuses them", () => {
    assert.deepEqual(dev.plan("typecheck", []), {
      ok: true,
      value: [
        {
          cwd: "plugins/agentree-statusline",
          argv: ["npm", "run", "-s", "typecheck"],
        },
      ],
    });
    assert.deepEqual(dev.plan("typecheck", ["--watch"]), {
      ok: false,
      error: { kind: "unexpected-args", command: "typecheck" },
    });
  });

  test("an unknown command returns an error value", () => {
    assert.deepEqual(dev.plan("nope", []), {
      ok: false,
      error: { kind: "unknown-command", command: "nope" },
    });
  });

  test("every script a step names exists and none are Python", () => {
    Object.entries(dev.COMMANDS).forEach(([name, spec]) => {
      spec.steps.forEach((s) => {
        s.argv.forEach((word) => {
          assert.equal(
            word.endsWith(".py"),
            false,
            `${name}: unexpected Python script ${word}`,
          );
          if ((word.endsWith(".sh") || word.endsWith(".ts")) && !word.includes("*")) {
            const target = path.join(dev.ROOT, s.cwd, word);
            assert.equal(
              fs.existsSync(target) && fs.statSync(target).isFile(),
              true,
              `${name}: ${target}`,
            );
          }
        });
      });
    });
  });

  test("every step runs in a folder that exists", () => {
    Object.entries(dev.COMMANDS).forEach(([name, spec]) => {
      spec.steps.forEach((s) => {
        const dir = path.join(dev.ROOT, s.cwd);
        assert.equal(
          fs.existsSync(dir) && fs.statSync(dir).isDirectory(),
          true,
          name,
        );
      });
    });
  });
});

describe("main", () => {
  test("help lists every command", () => {
    const { rc, out } = invokeMain("--help");
    assert.equal(rc, 0);
    Object.keys(dev.COMMANDS).forEach((name) => {
      assert.equal(out.includes(name), true, `missing command ${name} in help`);
    });
  });

  test("list gives each command its help", () => {
    const { rc, out } = invokeMain("--list");
    assert.equal(rc, 0);
    Object.entries(dev.COMMANDS).forEach(([name, spec]) => {
      assert.equal(out.includes(`[${spec.category}]`), true);
      assert.match(
        out,
        new RegExp(`^  ${escapeRegex(name)} +${escapeRegex(spec.help)}$`, "m"),
      );
    });
  });

  test("command help is usage-dev's own", () => {
    const { rc, out } = invokeMain("figures", "--help");
    assert.equal(rc, 0);
    assert.equal(out.includes("usage-dev figures [ARGS...]"), true);
  });

  test("dry run prints the steps", () => {
    const { rc, out } = invokeMain("-n", "test", "--repeat", "3", "node");
    assert.equal(rc, 0);
    assert.equal(out, "(cd . && bash tests/all.sh --repeat 3 node)\n");
  });

  test("no command is a usage error", () => {
    const { rc, err } = invokeMain();
    assert.equal(rc, 2);
    assert.equal(err.includes("COMMAND"), true);
  });

  test("unknown command is a usage error", () => {
    assert.equal(invokeMain("nope").rc, 2);
  });

  test("arguments to a command without them are a usage error", () => {
    const { rc, err } = invokeMain("typecheck", "foo");
    assert.equal(rc, 2);
    assert.equal(err.includes("typecheck takes no arguments"), true);
  });
});

describe("run", () => {
  const scratchRoot = fs.mkdtempSync(path.join(os.tmpdir(), "usage-dev-"));
  const logFile = path.join(scratchRoot, "log");

  const makeSteps = (
    ...names: readonly string[]
  ): readonly dev.PlannedStep[] =>
    names.map((n) => ({ cwd: ".", argv: [path.join(scratchRoot, n), "x"] }));

  const readRan = (): readonly string[] =>
    fs
      .readFileSync(logFile, "utf8")
      .trim()
      .split(/\s+/)
      .filter((_, idx) => idx % 2 === 0);

  before(() => {
    const stubs: readonly (readonly [string, number])[] = [
      ["pass", 0],
      ["fail", 3],
    ];
    stubs.forEach(([name, code]) => {
      writeExecutable(
        path.join(scratchRoot, name),
        `#!/bin/sh\necho "${name} $*" >>"${logFile}"\nexit ${code}\n`,
      );
    });
  });

  after(() => {
    fs.rmSync(scratchRoot, { recursive: true, force: true });
  });

  test("every step runs when each passes", () => {
    fs.rmSync(logFile, { force: true });
    assert.equal(dev.run(makeSteps("pass", "pass"), scratchRoot), 0);
    assert.deepEqual(readRan(), ["pass", "pass"]);
  });

  test("it stops at the first failure with its status", () => {
    fs.rmSync(logFile, { force: true });
    assert.equal(dev.run(makeSteps("pass", "fail", "pass"), scratchRoot), 3);
    assert.deepEqual(readRan(), ["pass", "fail"]);
  });

  test("a program not on PATH is 127", () => {
    const errChunks: string[] = [];
    const rc = dev.run(
      [{ cwd: ".", argv: ["usage-dev-no-such-program"] }],
      scratchRoot,
      {
        spawn: (cwd, argv) => {
          const res = spawnSync(argv[0], argv.slice(1), {
            cwd,
            env: { PATH: scratchRoot },
            stdio: "ignore",
          });
          return { status: res.status, error: res.error };
        },
        writeStderr: (text) => {
          errChunks.push(text);
        },
      },
    );
    assert.equal(rc, 127);
    assert.equal(errChunks.join("").includes("not on PATH"), true);
  });
});

describe("diff-grid-fixtures", () => {
  test("parses default and explicit CLI arguments", () => {
    assert.deepEqual(diffGrid.parseArgs([]), {
      kind: "ok",
      value: { base: "HEAD", files: [], show: 3 },
    });
    assert.deepEqual(
      diffGrid.parseArgs(["master~3", "iterm-tmux.json", "--show", "10"]),
      {
        kind: "ok",
        value: { base: "master~3", files: ["iterm-tmux.json"], show: 10 },
      },
    );
    assert.equal(diffGrid.parseArgs(["--show", "nope"]).kind, "error");
    assert.equal(diffGrid.parseArgs(["--help"]).kind, "help");
  });

  test("reports unchanged, span-only, text-changed, added, and removed cases", () => {
    const oldFix: diffGrid.GridFixture = {
      rows: ["turn"],
      layout: [{ b: 2, a: 1 }],
      draw: [
        { row: "turn", keys: ["cost"], cols: 80, hide: [], spill: false, spans: [["$1", "F_GRN"]] },
        { row: "turn", keys: ["ctx"], cols: 80, hide: [], spill: false, spans: [["10k", "F_BLU"]] },
        { row: "turn", keys: ["old"], cols: 80, hide: [], spill: false, spans: [["old", "F_RED"]] },
      ],
    };
    const newFix: diffGrid.GridFixture = {
      rows: ["turn"],
      layout: [{ a: 1, b: 2 }],
      draw: [
        { row: "turn", keys: ["cost"], cols: 80, hide: [], spill: false, spans: [["$1", "F_AMB"]] },
        { row: "turn", keys: ["ctx"], cols: 80, hide: [], spill: false, spans: [["12k", "F_BLU"]] },
        { row: "turn", keys: ["new"], cols: 80, hide: [], spill: false, spans: [["new", "F_GRN"]] },
      ],
    };
    const lines = diffGrid.formatComparison("sample.json", "HEAD", oldFix, newFix, 2);
    assert.equal(
      lines[0],
      "sample.json  layout 1/1  rows same  draw 3/3 changed 2 (text 1, spans only 1) added 1 removed 1",
    );
    assert.equal(lines[2], '    old "10k"');
    assert.equal(lines[3], '    new "12k"');
    assert.deepEqual(
      diffGrid.formatComparison("missing.json", "HEAD", null, newFix, 3),
      ["missing.json not at HEAD"],
    );
  });
});

describe("palette-review", () => {
  test("parses CLI flags cleanly", () => {
    assert.deepEqual(palette.parseArgs([]), {
      kind: "ok",
      value: { oldRev: null, nearestCount: 0, noDrawings: false },
    });
    assert.deepEqual(
      palette.parseArgs(["--old", "HEAD~1", "--nearest", "4", "--no-drawings"]),
      {
        kind: "ok",
        value: { oldRev: "HEAD~1", nearestCount: 4, noDrawings: true },
      },
    );
    assert.equal(palette.parseArgs(["--nearest", "bad"]).kind, "error");
    assert.equal(palette.parseArgs(["--help"]).kind, "help");
  });

  test("builds review directly from spec.ts constants", () => {
    const specSource = fs.readFileSync(
      path.join(dev.ROOT, "plugins/agentree-statusline/src/spec.ts"),
      "utf8",
    );
    const entries = palette.currentColours(specSource);
    assert.ok(entries.length > 40);
    const rendered = palette.formatReview(entries, {
      oldRev: null,
      oldByName: null,
      nearestCount: 2,
      drawings: [],
    });
    assert.equal(rendered.includes("The two colour sets"), true);
    assert.equal(rendered.includes("Pairs that must stay apart"), true);
    assert.equal(rendered.includes("Names sharing one 256 entry"), true);
    assert.equal(rendered.includes("nearest:"), true);
  });
});
