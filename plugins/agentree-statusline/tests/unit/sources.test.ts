// The usage-source reader against its cases.  Every case is in
// tests/fixtures/sources/, as committed data; this runs each through the
// TypeScript and compares.  conditions.json, limits.json and
// projections.json hold the credits' conditions, and the limits and
// calibration scope a reading projects to.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  accountHigh, cachedReading, claudeOauthReading, creditsReading, cacheName, claudeUsageTracker, commandReading, epoch,
  hasReading, isCacheName, nativeReading, normalise, number, periodBounds,
  HIGHS_PERIOD, HIGHS_SOURCE, oauthLimitWindows, withSideWindows,
} from "../../src/sources_node.ts";
import { parseJson } from "../../src/exact.ts";
import type { Dict } from "../../src/sources_node.ts";
import { colour, met, shown } from "../../src/credits.ts";
import { isDict, pyGet, pyTruthy } from "../../src/py.ts";
import { seedLimitsSnapshot } from "../../src/claude_calib_node.ts";
import {
  legacyLimits, NO_LIMITS, plistLoads, prepareClaudeReading,
  statusSourceContext, trackerReading,
} from "../../src/claude_sources_node.ts";

const FIXTURES = path.join(import.meta.dirname, "..", "..", "..", "..", "tests",
                           "fixtures", "sources");

// The fixtures carry NaN, so they are read the way Python's json.loads
// reads JSON.
function load(name: string): any {
  return parseJson(fs.readFileSync(path.join(FIXTURES, name), "utf8"));
}

// Plain objects, so deepEqual compares values and not prototypes, and
// -0 as 0, which JSON cannot tell apart either.
function canon(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canon);
  if (isDict(value)) {
    const out: Dict = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) out[k] = canon(v);
    }
    return out;
  }
  return Object.is(value, -0) ? 0 : value;
}

function same(actual: unknown, expected: unknown, what: string) {
  assert.deepEqual(canon(actual), canon(expected), what);
}

function scratch(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "sources-test."));
}

// Run a command just written once, with nothing on stdin and no deadline,
// before commandReading times it, and drop the "$0.stdin" it may leave.
// macOS checks a new executable on its first run in one daemon the whole
// machine shares, and the checks queue: with tests/all.sh's suites writing
// commands side by side one took 15 seconds, past commandReading's five,
// and the case read no reading.
function warm(file: string) {
  spawnSync(file, [], { stdio: "ignore" });
  fs.rmSync(file + ".stdin", { force: true });
}

// Sorted keys at every level: one text per value, to sort cache files by.
function sorted(value: unknown): string {
  return JSON.stringify(value, (_k, v) => (isDict(v)
    ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v));
}

function setTz(tz: string) {
  process.env.TZ = tz;
}

// What the 💳 row's limits and the calibration scope of each tracker and
// collect case's reading are, by case name (and step).
const PROJECTIONS = load("projections.json");

const counts: { [group: string]: number } = {};
function count(group: string) {
  counts[group] = (counts[group] ?? 0) + 1;
}

test("values: epoch, _number, period_bounds, cache_name", () => {
  const v = load("values.json");
  for (const c of v.epoch) {
    same(epoch(c.input), c.expected, "epoch " + JSON.stringify(c.input));
    count("values");
  }
  for (const c of v.number) {
    same(number(c.input, c.upper), c.expected,
         "number " + JSON.stringify(c.input) + " upper " + c.upper);
    count("values");
  }
  for (const c of v.period_bounds) {
    same(periodBounds(c.kind, c.now), c.expected, c.kind + " " + c.now);
    count("values");
  }
  for (const c of v.cache_name) {
    assert.equal(cacheName(c.input[0], c.input[1], c.input[2], c.input[3]),
                 c.expected);
    assert.ok(isCacheName(c.expected), c.expected);
    count("values");
  }
});

// findCompatible opens a usage cache's name and nothing else in the state
// directory, as findCompatible does.
test("isCacheName", () => {
  const h = "0123456789abcdef".repeat(4);
  assert.ok(isCacheName(h + ".json"));
  for (const n of [`claude-calibration-${h}.json`, `reported-${h}.json`,
    `claude-agent-offsets-${h}.json`, `${h}.cache`, `${h}.json.1`,
    h.slice(1) + ".json", h.toUpperCase() + ".json"]) {
    assert.ok(!isCacheName(n), n);
  }
});

test("normalise, has_reading, _cached_reading", () => {
  for (const c of load("normalise.json")) {
    const clean = normalise(c.input, "cmd");
    same(clean, c.expected, c.name);
    assert.equal(hasReading(clean), c.has_reading, c.name);
    for (const ttl of ["60", "300"]) {
      same(cachedReading(c.input, "cmd", c.now, Number(ttl)), c.cached[ttl],
           c.name + " ttl " + ttl);
    }
    count("normalise");
  }
});

test("credits_reading", () => {
  for (const c of load("credits.json")) {
    same(creditsReading(c.raw, c.now), c.expected, c.name);
    count("credits");
  }
});

test("claude_oauth_reading: every seven_day_* window, the plan's first",
  () => {
    // An answer the experimental-claude-oauth source may get.
    const raw = { seven_day_sonnet: { utilization: 4 },
      seven_day_omelette: { utilization: 5 }, seven_day_opus: null,
      seven_day_zz: { utilization: null }, extra_usage: { utilization: 9 },
      seven_day: { utilization: 2 }, five_hour: { utilization: 1 } };
    const r = claudeOauthReading(raw, 1_700_000_000) as Dict;
    const windows = (r.buckets as Dict[]).flatMap((b) => b.windows as Dict[]);
    assert.deepEqual(windows.map((w) => [w.id, w.used_percent]),
      [["five_hour", 1], ["seven_day", 2], ["seven_day_omelette", 5],
       ["seven_day_sonnet", 4]]);
    assert.deepEqual(windows.map((w) => w.duration_seconds),
      [18000, 604800, 604800, 604800]);
  });

test("claude_oauth_reading: the legacy keys and the limits list", () => {
  for (const c of load("oauth.json")) {
    same(oauthLimitWindows(c.raw).map(([key, id]) => [key, id]), c.limits,
         c.name);
    same(claudeOauthReading(c.raw, c.now), c.expected, c.name);
    count("oauth");
  }
});

test("credits: met, shown and colour", () => {
  const d = load("conditions.json") as unknown as Dict;
  const now = d.now as number;
  const credits = d.credits as Dict[];
  const byName = Object.fromEntries(credits.map((c) => [c.name, c.credit]));
  for (const c of credits) {
    same((d.conditions as unknown[]).map((k) => met(c.credit, k, now)),
         c.met, String(c.name));
    count("conditions");
  }
  for (const c of d.shown as Dict[]) {
    same(shown(byName[String(c.credit)], c.conditions, now), c.shown,
         String(c.credit));
  }
  for (const c of d.colours as Dict[]) {
    same(colour(byName[String(c.credit)], c.amber, c.red, now), c.colour,
         String(c.credit));
  }
});

test("native_reading", () => {
  for (const c of load("native.json")) {
    same(nativeReading("claude", c.context), c.expected, c.name);
    count("native");
  }
});

test("tracker: plist store to reading", async () => {
  const dir = scratch();
  const file = path.join(dir, "tracker.plist");
  const env = { AGENTREE_STATUSLINE_CLAUDE_TRACKER_PLIST: file };
  try {
    for (const c of load("tracker.json")) {
      setTz(c.tz);
      fs.writeFileSync(file, c.plist);
      const bytes = new Uint8Array(fs.readFileSync(file));
      if (isDict(c.tracker_reading) && "raises" in c.tracker_reading) {
        assert.throws(() => trackerReading(plistLoads(bytes)), c.name);
      } else {
        same(trackerReading(plistLoads(bytes)), c.tracker_reading, c.name);
      }
      // A store expat refuses, or one that is not a dict, is no reading in
      // both languages: neither readout falls over on it.
      const reading = await claudeUsageTracker(env);
      same(reading, c.expected, c.name);
      same(legacyLimits(reading), PROJECTIONS.tracker[c.name], c.name);
      count("tracker");
    }
  } finally {
    setTz("UTC");
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("command_reading and what it is sent", async () => {
  const dir = scratch();
  try {
    // One file, rewritten for each case: macOS looks over every new
    // executable on its first run, for a tenth of a second, and a file it
    // has looked at once it lets run.  A case with no script gets a name
    // never written.
    const file = path.join(dir, "cmd");
    for (const c of load("command.json")) {
      fs.rmSync(file + ".stdin", { force: true });
      if (c.script !== null) {
        fs.writeFileSync(file, c.script);
        fs.chmodSync(file, c.executable ? 0o700 : 0o600);
        // Not the case that times out on purpose: it reads nothing either
        // way, and its first run would sleep for its seconds.
        if (c.executable && c.timeout >= 1) warm(file);
      }
      const run = c.script !== null ? file : path.join(dir, "missing");
      same(await commandReading(run, c.context, c.timeout), c.expected,
           c.name);
      let stdin: string | null = null;
      try { stdin = fs.readFileSync(run + ".stdin", "utf8"); } catch { /**/ }
      assert.equal(stdin, c.stdin, c.name + " stdin");
      count("command");
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("legacy_limits", () => {
  try {
    for (const c of load("limits.json")) {
      setTz(c.tz);
      same(legacyLimits(c.reading), c.expected, c.name + " in " + c.tz);
      count("limits");
    }
  } finally {
    setTz("UTC");
  }
});

test("collect: scenarios over one state directory", async () => {
  setTz("UTC");
  for (const scenario of load("collect.json")) {
    const dir = scratch();
    const stateDir = path.join(dir, "state");
    const tracker = path.join(dir, "tracker.plist");
    const config = path.join(dir, "config");
    fs.mkdirSync(config);
    const env = { AGENTREE_STATUSLINE_STATE_DIR: stateDir,
                  AGENTREE_STATUSLINE_CLAUDE_TRACKER_PLIST: tracker,
                  CLAUDE_CONFIG_DIR: config };
    const put = (value: unknown) =>
      parseJson(JSON.stringify(value).replaceAll("${DIR}", dir));
    const scrub = (value: unknown) =>
      JSON.parse(JSON.stringify(canon(value)).replaceAll(dir, "${DIR}"));
    try {
      let n = 0;
      for (const s of scenario.steps) {
        const what = scenario.name + ", step " + n++;
        for (const [name, script] of Object.entries(s.commands)) {
          fs.writeFileSync(path.join(dir, name), script as string,
                           { mode: 0o700 });
          warm(path.join(dir, name));
        }
        if (s.tracker === null) fs.rmSync(tracker, { force: true });
        else fs.writeFileSync(tracker, s.tracker);
        const configFile = path.join(config, ".claude.json");
        if (s.claude_json === null) fs.rmSync(configFile, { force: true });
        else fs.writeFileSync(configFile, s.claude_json);
        const spec = s.spec.replaceAll("${DIR}", dir);
        const context = s.context !== null ? s.context
          : statusSourceContext(spec, s.session, "claude-opus-5-5", s.now,
                                s.payload);
        same(context, put(s.built_context), what + " context");
        const prepared = await prepareClaudeReading(
          spec, s.account, s.period, context, s.now, env);
        same(scrub(prepared.reading), s.reading, what + " reading");
        const projected = PROJECTIONS.collect[scenario.name][n - 1];
        same(prepared.limits, projected.limits, what + " limits");
        // The calibration cache's scope, fresh or cached alike.
        const snap = seedLimitsSnapshot(
          pyTruthy(prepared.reading) ? prepared.limits : NO_LIMITS,
          prepared.reading);
        assert.equal(scrub(String(pyGet(snap, "_scope", ""))),
                     projected.scope, what + " scope");
        // Every cache file, as the case pins it: the same contents under
        // the same names.
        const files: Dict[] = [];
        for (const entry of fs.readdirSync(stateDir).sort()) {
          if (!entry.endsWith(".json")) continue;
          const value = parseJson(fs.readFileSync(
            path.join(stateDir, entry), "utf8")) as Dict;
          assert.equal(entry, cacheName(value.agent as string,
                                        value.source as string,
                                        value.account_name as string,
                                        value.period_start as string),
                       what + " cache name");
          files.push(scrub(value));
          // The config's other fields never reach a cache.
          assert.ok(!JSON.stringify(value).includes("canary"), what);
        }
        const order = (list: unknown[]) =>
          list.map((f) => canon(f)).sort((a, b) =>
            sorted(a) < sorted(b) ? -1 : 1);
        same(order(files), order(s.state), what + " state");
        count("collect");
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("each window reads at the highest the account has given for it", async () => {
  // Sessions on 20, the OAuth reading on 21 and an idle session's stale 16
  // all read 21.
  const files: { [key: string]: Dict } = {};
  const key = (...k: string[]) => k.join("\0");
  const store = {
    load: (a: string, s: string, acc: string, p: string) =>
      structuredClone(files[key(a, s, acc, p)] ?? {}),
    save: (a: string, s: string, acc: string, p: string, v: Dict) => {
      files[key(a, s, acc, p)] = structuredClone(v);
    },
    findCompatible: () => ({}),
  };
  const acct = "account:aec47d42ff6857fec81c29d6";
  const other = "account:0123456789abcdef01234567";
  const now = 1793786000, reset = 1794272400;
  const weekly = (pct: number, at = reset, ident: Dict = {}): Dict => ({
    schema_version: 1, as_of: now, ...ident,
    buckets: [{ id: "default", label: "default", windows: [{
      id: "seven_day", duration_seconds: 604800, resets_at: at,
      used_percent: pct }] }],
  });
  const pct = (v: unknown) =>
    (((v as Dict).buckets as Dict[])[0].windows as Dict[])[0].used_percent;
  const high = (v: Dict, at = now) => accountHigh("claude", v, at, store);
  assert.equal(pct(await high(weekly(20, reset, { account_id: acct }))), 20);
  assert.equal(pct(await high(weekly(21, reset + 0.435,
                                     { account_name: acct }))), 21);
  const stale = weekly(16, reset, { account_id: acct });
  assert.equal(pct(await high(stale)), 21);
  assert.equal(pct(stale), 16, "the reading given is not changed");
  assert.equal(pct(await high(weekly(20, reset, { account_id: acct }))), 21);
  assert.equal(pct(await high(weekly(16, reset, { account_id: other }))), 16);
  assert.equal(pct(await high(weekly(16))), 16);
  assert.equal(pct(await high(weekly(5, reset + 604800,
                                     { account_id: acct }))), 5);
  assert.equal(pct(await high(weekly(2, reset + 604800,
                                     { account_id: acct }), reset + 1)), 5);
  assert.equal(pct(await high(weekly(1, reset, { account_id: acct }),
                              reset + 1)), 1);
  files[key("claude", HIGHS_SOURCE, other, HIGHS_PERIOD)] = { windows: [1] };
  assert.equal(pct(await high(weekly(3, reset, { account_id: other }))), 3);
});

test("withSideWindows adds only the windows the reading lacks, each " +
     "until its own reset, with its own as_of", () => {
  const now = 1793786000, old = now - 900;
  const win = (id: string, pct: number, reset: number | null,
               extra: Dict = {}): Dict => ({ id, duration_seconds: 604800,
    used_percent: pct, resets_at: reset, ...extra });
  const reading = (as_of: number, windows: Dict[]): Dict => ({
    schema_version: 1, as_of, source: "native",
    buckets: [{ id: "default", label: "default", windows }] });
  const native = reading(now, [win("seven_day", 87, now + 86400)]);
  const side = reading(old, [
    win("seven_day_overage_included", 6, now + 600, { as_of: old }),
    win("seven_day_omelette", 3, now - 1, { as_of: old }),
    win("seven_day_opus", 2, null, { as_of: old }),
    win("seven_day", 24, now + 86400, { as_of: old })]);
  const ids = (r: Dict) => ((r.buckets as Dict[])[0].windows as Dict[])
    .map((w) => [w.id, w.used_percent, w.as_of ?? null]);
  const merged = withSideWindows(native, side, now);
  // The native week stands; the Fable week is added with its own as_of;
  // the one past its reset, and the one with none, are not.
  assert.deepEqual(ids(merged), [["seven_day", 87, null],
    ["seven_day_overage_included", 6, old]]);
  assert.equal(merged.as_of, now);
  assert.deepEqual(ids(native), [["seven_day", 87, null]],
                   "the reading given is not changed");
  assert.equal(withSideWindows(native, null, now), native);
  // Past the Fable week's reset, nothing is added.
  assert.deepEqual(ids(withSideWindows(native, side, now + 600)),
                   [["seven_day", 87, null]]);
  // A reading with none takes the side's windows, and its as_of.
  const alone = withSideWindows({}, side, now);
  assert.equal(alone.as_of, old);
  assert.deepEqual(ids(alone).map(([id]) => id),
                   ["seven_day_overage_included", "seven_day"]);
});

test("every case ran", () => {
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  console.log("# sources shared cases: " + total + " " +
              JSON.stringify(counts));
  assert.ok(total > 0);
});
