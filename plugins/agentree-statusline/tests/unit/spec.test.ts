// spec.ts holds the glyphs, colours, widths and cuts every other module
// reads.  These pin their forms, and hold the colours to what a terminal
// can draw: every 256 value an entry Claude Code's rounding gives back,
// every true value beside it, the dimmed ones readable drawn faint, and
// every ramp rising.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import * as spec from "../../src/spec.ts";
import {
  DIMMED, FAINT_FLOOR, PALETTE, ansi256, contrast, faint, hexOfRgb, lab,
  nearest, rgbOf as parseRgb, xterm,
} from "../../../../scripts/palette-review.ts";
import type { Rgb } from "../../../../scripts/palette-review.ts";

test("glyphs are literals", () => {
  assert.equal(spec.E_TOK, "🧩");
});

test("colours are hex, and an alias is its target's value", () => {
  assert.equal(spec.F_BLU, "#00afff");
  assert.equal(spec.F_SHARE, spec.F_AMB);
});

test("tables are arrays", () => {
  assert.deepEqual(spec.EAW_WIDE[0], [4352, 4447]);
  assert.deepEqual(spec.WIDTH_PROFILES[0].profiles, ["tmux", "iterm"]);
});

const rgbOf = (value: string): Rgb => {
  assert.match(value, /^#[0-9a-f]{6}$/);
  return parseRgb(value);
};
const hex = hexOfRgb;

// ── The colours, by name ────────────────────────────────────────────────

const SOURCE = fs.readFileSync(
  path.join(import.meta.dirname, "..", "..", "src", "spec.ts"), "utf8");
// Every F_ and B_ name, in the order written, and the name each alias is.
const COLOUR_NAMES = [...SOURCE.matchAll(
  /^export const ([FB]_\w+) = (?:"#|[FB]_)/gm)].map((m) => m[1]);
const ALIASES = new Map([...SOURCE.matchAll(
  /^export const ([FB]_\w+) = ([FB]_\w+);/gm)].map((m) => [m[1], m[2]]));
const ALL = spec as unknown as { readonly [name: string]: unknown };
const SETS: { readonly [mode: string]: (name: string) => Rgb } = {
  "256": (name) => rgbOf(ALL[name] as string),
  true: (name) => rgbOf(spec.TRUE_COLOURS[name]),
};

test("the colour names are read", () => {
  assert.ok(COLOUR_NAMES.length > 40);
  assert.equal(ALIASES.get("F_SHARE"), "F_AMB");
  assert.equal(PALETTE.length, 80);
});

test("every 256 value is a palette entry Claude Code's rounding gives back",
  () => {
    for (const name of COLOUR_NAMES) {
      const rgb = SETS["256"](name);
      const i = ansi256(rgb);
      const back = PALETTE.includes(i) && hex(xterm(i)) === hex(rgb);
      assert.ok(back, `${name} ${hex(rgb)} is not on the 256-colour ` +
        `palette, so it draws as ${hex(xterm(i))} under tmux; the nearest ` +
        `entry is ${nearest(rgb)}, "${hex(xterm(nearest(rgb)))}"`);
    }
  });

test("every colour has its true value, an alias its target's", () => {
  assert.deepEqual(Object.keys(spec.TRUE_COLOURS), COLOUR_NAMES);
  for (const name of COLOUR_NAMES) {
    SETS.true(name);
    const target = ALIASES.get(name);
    if (target === undefined) continue;
    assert.equal(spec.TRUE_COLOURS[name], spec.TRUE_COLOURS[target], name);
  }
});

test("a colour a dim figure takes is readable drawn faint on black", () => {
  for (const name of DIMMED) {
    for (const [mode, of] of Object.entries(SETS)) {
      const rgb = of(name);
      const c = contrast(faint(rgb), [0, 0, 0]);
      assert.ok(c >= FAINT_FLOOR, `${name}'s ${mode} value ${hex(rgb)} ` +
        `drawn faint on black is ${c.toFixed(2)}:1, under the ` +
        `${FAINT_FLOOR}:1 floor; pick a lighter one of its hue`);
    }
  }
});

// A ramp resolved in a mode, with adjacent levels that draw the same there
// collapsed, has each level lighter than the one below it.  A level drawn
// faint is drawn at half each channel.
test("every ramp names colours and rises in both sets", () => {
  for (const [hue, levels] of Object.entries(spec.RAMPS)) {
    for (const lv of levels) {
      assert.ok(COLOUR_NAMES.includes(lv.ink), `RAMPS ${hue} names ` +
        `${lv.ink}, which is not a colour`);
    }
    for (const [mode, of] of Object.entries(SETS)) {
      const drawn: Rgb[] = [];
      for (const lv of levels) {
        const d = "faint" in lv && lv.faint ? faint(of(lv.ink)) : of(lv.ink);
        if (!drawn.length || hex(drawn[drawn.length - 1]) !== hex(d)) {
          drawn.push(d);
        }
      }
      for (let k = 1; k < drawn.length; k++) {
        assert.ok(lab(drawn[k])[0] > lab(drawn[k - 1])[0],
          `RAMPS ${hue} in the ${mode} set draws ${hex(drawn[k])} over ` +
          `${hex(drawn[k - 1])}, which is not lighter`);
      }
    }
  }
});
