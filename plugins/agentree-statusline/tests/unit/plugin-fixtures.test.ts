// tests/integration/fixtures.gen.ts, the fixture files the harness tests answer
// `$.fs` with, is what scripts/gen-plugin-fixtures.ts writes from the fixtures
// now: a fixture that changed without it would leave the harness testing
// the plugin against old bytes.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { render } from "../../scripts/gen-plugin-fixtures.ts";

const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)),
  "../integration/fixtures.gen.ts");

test("tests/integration/fixtures.gen.ts is current", () => {
  assert.ok(fs.readFileSync(OUT, "utf-8") === render(),
    "stale: run node plugins/agentree-statusline/scripts/gen-plugin-fixtures.ts");
});
