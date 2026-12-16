// plugins/agentree-statusline/scripts/check-exports.ts: verify unused and own-file-only export
// detection over in-memory virtual plugins, plus CLI exit codes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { createVirtualFileSystem } from "typescript/unstable/fs";
import { checkExports } from "../../scripts/check-exports.ts";

const ROOT = "/virtual-plugin";
const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)),
  "../../scripts/check-exports.ts");

function run(files: Readonly<Record<string, string>>) {
  const full: Record<string, string> = {};
  for (const [rel, text] of Object.entries(files)) {
    full[path.join(ROOT, rel)] = text;
  }
  return checkExports(ROOT, createVirtualFileSystem(full));
}

test("flags unused and own-file-only exports (including unused default), accepts imported ones", () => {
  const findings = run({
    "src/a.ts": [
      "export const USED = 1;",
      "export const OWN = 2;",
      "export const DEAD = 3;",
      "export const BOTH = USED + OWN;",
      "export default function main() { return BOTH; }",
    ].join("\n"),
    "src/b.ts": "import main, { USED, BOTH } from './a.ts'; export const X = USED + BOTH + main();",
    "src/c.ts": "export default function unusedDefault() { return 1; }",
    "tests/unit/b.test.ts": "import { X } from '../../src/b.ts'; void X;",
  });
  assert.deepEqual(findings, [
    { file: "src/a.ts", name: "DEAD", kind: "unused" },
    { file: "src/a.ts", name: "OWN", kind: "own-only" },
    { file: "src/c.ts", name: "default", kind: "unused" },
  ]);
});

test("tracks namespace imports, qualified types, multi-hop star re-exports, and dynamic imports", () => {
  const findings = run({
    "src/base.ts": [
      "export type Mode = 'a' | 'b';",
      "export const VAL = 1, STAR_VAL = 2;",
      "export function dynFn() { return VAL; }",
    ].join("\n"),
    "src/mid.ts": "export * from './base.ts';",
    "src/node.ts": "export * from './mid.ts';",
    "hooks/h.ts": "export function helper() { return 1; }",
    "tests/unit/all.test.ts": [
      "import * as n from '../../src/node.ts';",
      "const m: n.Mode = 'a';",
      "void [m, n.STAR_VAL];",
      "const U = new URL('../../hooks/h.ts', import.meta.url).href;",
      "const h = await import(U);",
      "h.helper();",
      "const b = await import('../../src/base.ts');",
      "b.dynFn();",
    ].join("\n"),
  });
  assert.deepEqual(findings, [
    { file: "src/base.ts", name: "VAL", kind: "own-only" },
  ]);
});

test("CLI --help exits 0 and unexpected arguments exit 2", () => {
  const help = execFileSync(process.execPath, [SCRIPT, "--help"], {
    encoding: "utf8",
  });
  assert.match(help, /usage: check-exports\.ts/);

  let status: number | undefined;
  try {
    execFileSync(process.execPath, [SCRIPT, "--unknown"], {
      stdio: "pipe",
    });
  } catch (err: unknown) {
    status = (err as { status?: number }).status;
  }
  assert.equal(status, 2);
});
