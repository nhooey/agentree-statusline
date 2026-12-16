// The band's cell helpers, cell by cell, cells.ts's.
//
// tests/fixtures/render/cells.json holds, as committed data, each helper
// over awkward inputs, under every profile, both mark spacings and the
// subscripts: each call's inputs and result, written once
// (cases_once.ts).  This builds the same Settings, runs the same call and
// compares.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import * as cells from "../../src/cells.ts";
import type { EtaPhase, EtaShown } from "../../src/cells.ts";
import {
  EMPTY_TRANSCRIPT, etaFinish, parseEtaReport, threadMode,
} from "../../src/claude_records.ts";
import type { EtaReport, ThreadMode } from "../../src/claude_records.ts";
import {
  agentThreadMode, parseStatus, stopped,
} from "../../src/agent_lifecycle.ts";
import * as fm from "../../src/formatting.ts";
import type { Env, Settings } from "../../src/formatting.ts";
import { paint, span } from "../../src/spans.ts";
import type { Span } from "../../src/spans.ts";
import { E_ETA } from "../../src/spec.ts";
import { firstMax, toFloat } from "../../src/exact.ts";
import { enc, revive as reviveSpans } from "./formatting_codec.ts";
import { readCases } from "./cases_once.ts";

const FIXTURES = path.join(import.meta.dirname, "..", "..", "..", "..", "tests",
  "fixtures");

type Case = { [k: string]: any };

function load(dir: string, name: string): Case {
  return readCases(fs.readFileSync(path.join(FIXTURES, dir, name + ".json"),
    "utf-8"));
}

/** formatting_codec's revive, and a NamedTuple, {"rec": fields}, as the
 * record of its fields. */
function revive(v: any): any {
  if (Array.isArray(v)) return v.map(revive);
  if (v !== null && typeof v === "object" && Object.keys(v).length === 1 &&
    "rec" in v) {
    return Object.fromEntries(Object.entries(v.rec).map(([k, x]) =>
      [k, revive(x)]));
  }
  if (v !== null && typeof v === "object" && !("span" in v) &&
    !("$float" in v)) {
    return Object.fromEntries(Object.entries(v).map(([k, x]) =>
      [k, revive(x)]));
  }
  return reviveSpans(v);
}

const ENVS: { [name: string]: Env } = load("formatting", "settings").envs;

const built = new Map<string, Settings>();
function settingsFor(cfg: [string, boolean, boolean]): Settings {
  const key = cfg.join("/");
  let st = built.get(key);
  if (!st) {
    st = fm.settings(ENVS[cfg[0]], cfg[1], cfg[2]);
    built.set(key, st);
  }
  return st;
}

/** Runs `body` with TZ restored after, as the zone cases change it. */
function keepingTz(body: () => void): void {
  const saved = process.env.TZ;
  try {
    body();
  } finally {
    if (saved === undefined) delete process.env.TZ;
    else process.env.TZ = saved;
  }
}

// Each case's function by name, called with the case's arguments:
// settings first where the function takes them.
const FNS: { [fn: string]: (st: Settings, a: any[]) => unknown } = {
  render_tokens: (st, a) => cells.CELLS.tok(st, a[0], a[1], a[2]),
  main_doing: (_st, a) => cells.mainDoing(a[0]),
  render_cost: (st, a) => cells.costText(st, a[0], a[1]),
  render_diff: (st, a) => cells.diffFig(st, a[0], a[1]),
  model_label: (_st, a) => cells.modelLabel(a[0]),
  model_spec: (_st, a) => cells.modelSpec(a[0]),
  effort_glyph: (_st, a) => cells.effortGlyph(a[0]),
  eta_reading: (_st, a) => {
    const shown = cells.etaShown(parseEtaReport(a[0]), null, a[1], a[2],
      a[0] === null ? { kind: "none" }
        : stopped(parseStatus(a[3])) ? { kind: "ended", at: a[4] }
        : { kind: "live" });
    switch (shown.kind) {
      case "none": return null;
      case "unknown":
      case "hidden": return [];
      case "counting": return [shown.share, shown.left];
      case "over": return [1.0, -shown.by];
    }
    const unreachable: never = shown;
    return unreachable;
  },
  inherit_eta: (_st, a) => {
    const got = cells.inheritEta(parseEtaReport(a[0]), a[1], a[2]);
    return got === null ? (a[0] === null ? null : []) : [got.at, got.left];
  },
  project_name: (_st, a) => cells.projectName(a[0], a[1]),
};

/** fn's result as the fixtures write it, or the mark of a throw. */
function attempt(fn: () => unknown): unknown {
  try {
    return enc(fn());
  } catch {
    return { raises: true };
  }
}

test("cells: every renderer over its awkward inputs", () => {
  const counts = new Map<string, number>();
  keepingTz(() => {
    for (const c of load("render", "cells").cases) {
      const st = settingsFor(c.cfg);
      if (c.tz) process.env.TZ = c.tz;
      const call = FNS[c.fn];
      assert.ok(call, "no function for " + c.fn);
      const got = attempt(() => call(st, revive(c.args)));
      assert.deepEqual(got, c.out,
        `${c.fn}${JSON.stringify(c.args)} under ${c.cfg} ${c.tz ?? ""}`);
      counts.set(c.fn, (counts.get(c.fn) ?? 0) + 1);
    }
  });
  for (const fn of Object.keys(FNS)) assert.ok(counts.get(fn), fn);
});

test("etaShown: state table over report, inherited, phase and clock", () => {
  const T0 = 1_786_846_400;
  const rows: readonly {
    name: string;
    own: EtaReport | null;
    inh: EtaReport | null;
    startMs: unknown;
    now: number;
    phase: EtaPhase;
    want: EtaShown;
  }[] = [
    { name: "no transcript -> none",
      own: { at: T0, left: 60 }, inh: null, startMs: T0 * 1000, now: T0 + 10,
      phase: { kind: "none" }, want: { kind: "none" } },
    { name: "transcript, no report -> unknown",
      own: null, inh: null, startMs: T0 * 1000, now: T0 + 10,
      phase: { kind: "live" }, want: { kind: "unknown" } },
    { name: "unknown -> counting (report, left > 0)",
      own: { at: T0 + 60, left: 180 }, inh: null, startMs: T0 * 1000,
      now: T0 + 120, phase: { kind: "live" },
      want: { kind: "counting", share: 0.5, left: 120 } },
    { name: "counting -> counting (newer report replaces own)",
      own: { at: T0 + 100, left: 100 }, inh: null, startMs: T0 * 1000,
      now: T0 + 150, phase: { kind: "live" },
      want: { kind: "counting", share: 0.75, left: 50 } },
    { name: "counting -> counting (inherited pushes finish out)",
      own: { at: T0 + 60, left: 60 }, inh: { at: T0, left: 300 },
      startMs: T0 * 1000, now: T0 + 150, phase: { kind: "live" },
      want: { kind: "counting", share: 0.5, left: 150 } },
    { name: "counting -> over (clock passes finish, amber +)",
      own: { at: T0, left: 60 }, inh: null, startMs: T0 * 1000, now: T0 + 90,
      phase: { kind: "live" },
      want: { kind: "over", by: 30, signedOff: false } },
    { name: "counting -> signedOff at exact report (0s left)",
      own: { at: T0 + 60, left: 0 }, inh: null, startMs: T0 * 1000,
      now: T0 + 60, phase: { kind: "live" },
      want: { kind: "counting", share: 1, left: 0 } },
    { name: "over -> signedOff while still live (red +)",
      own: { at: T0 + 60, left: 0 }, inh: null, startMs: T0 * 1000,
      now: T0 + 90, phase: { kind: "live" },
      want: { kind: "over", by: 30, signedOff: true } },
    { name: "own 0s with later inherited finish is not signedOff",
      own: { at: T0 + 60, left: 0 }, inh: { at: T0, left: 80 },
      startMs: T0 * 1000, now: T0 + 90, phase: { kind: "live" },
      want: { kind: "over", by: 10, signedOff: false } },
    { name: "signedOff -> hidden when main thread is idle",
      own: { at: T0 + 60, left: 0 }, inh: null, startMs: T0 * 1000,
      now: T0 + 120, phase: { kind: "idle", at: T0 + 70 },
      want: { kind: "hidden" } },
    { name: "signedOff -> hidden when agent has ended",
      own: { at: T0 + 60, left: 0 }, inh: { at: T0, left: 60 },
      startMs: T0 * 1000, now: T0 + 120, phase: { kind: "ended", at: T0 + 70 },
      want: { kind: "hidden" } },
    { name: "idle freezes non-signed-off overrun at idle_at",
      own: { at: T0, left: 60 }, inh: null, startMs: T0 * 1000, now: T0 + 300,
      phase: { kind: "idle", at: T0 + 100 },
      want: { kind: "over", by: 40, signedOff: false } },
    { name: "idle keeps ∞ report counting",
      own: { at: T0, left: Infinity }, inh: null, startMs: T0 * 1000,
      now: T0 + 300, phase: { kind: "idle", at: T0 + 100 },
      want: { kind: "counting", share: 0, left: Infinity } },
    { name: "ended hides ∞ report",
      own: { at: T0, left: Infinity }, inh: null, startMs: T0 * 1000,
      now: T0 + 300, phase: { kind: "ended", at: T0 + 100 },
      want: { kind: "hidden" } },
    { name: "ended freezes overrun at end",
      own: { at: T0, left: 60 }, inh: null, startMs: T0 * 1000, now: T0 + 300,
      phase: { kind: "ended", at: T0 + 90 },
      want: { kind: "over", by: 30, signedOff: false } },
    { name: "counting / signedOff -> unknown on new prompt (cleared report)",
      own: null, inh: null, startMs: (T0 + 200) * 1000, now: T0 + 210,
      phase: { kind: "live" }, want: { kind: "unknown" } },
  ];
  for (const r of rows) {
    assert.deepEqual(
      cells.etaShown(r.own, r.inh, r.startMs, r.now, r.phase),
      r.want,
      r.name,
    );
  }
});

test("etaShown and CELLS.eta match the tuple oracle over 10000 " +
  "random inputs", () => {
  const st = fm.settings(ENVS.truecolor ?? {}, true, false, 5);
  let seed = 0x51a8_c0de;
  const rnd = (): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x1_0000_0000;
  };
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)];

  // Tuple-based reference oracle for reading, cell spans and inheritance.
  const refReading = (eta: readonly number[] | null, startMs: unknown,
    now: number, isStopped: boolean, end: number | null):
    null | readonly [] | readonly [number, number] => {
    if (eta === null) return null;
    if (!eta.length) return [];
    let t = now;
    if (end !== null && isStopped) t = Math.min(t, end);
    const ms = toFloat(startMs);
    let t0 = ms === null ? null : ms / 1000.0;
    const [at, said] = eta;
    if (t0 !== null) t0 = Math.min(t0, at);
    const total = said + (t0 !== null ? at - t0 : 0.0);
    const gone = t - (t0 !== null ? t0 : at);
    const share = total > 0 ? gone / total : 1.0;
    return [Math.min(1.0, Math.max(0.0, share)), total - gone];
  };
  const refCell = (reported: readonly number[] | null, startMs: unknown,
    now: number, isStopped: boolean, end: number | null,
    signedOff: boolean): Span[] => {
    const got = refReading(reported, startMs, now, isStopped, end);
    if (got === null || !got.length) return [];
    const left = got[1];
    if (left < 0) {
      return [span(E_ETA), span(fm.padVal(st, cells.A_ETA_FIG_W,
        "+" + fm.durFmt(st, -left)), signedOff ? "F_OVER" : "F_AMB")];
    }
    const fig = cells.etaLeftFig(st, left);
    return [span(E_ETA),
      paint(fm.grade("duration", "F_ETA", fig, st.colourMode),
        fm.padVal(st, cells.A_ETA_FIG_W, fig))];
  };
  const refInherit = (own: readonly number[] | null,
    finishes: readonly (number | null)[], startS: number | null):
    readonly number[] | null => {
    const ends = finishes.filter((f): f is number => f !== null);
    const mine = own && own.length ? etaFinish(own) : null;
    if (mine !== null) ends.push(mine);
    if (!ends.length || (mine !== null && ends.length === 1)) return own;
    const top = firstMax(ends);
    const at = startS ? startS : own && own.length ? own[0]
      : firstMax([0, ...ends.filter(Number.isFinite)]);
    return [at, top - at];
  };

  const T = 1_786_847_000;
  const randEtaArr = (allowNull: boolean): readonly number[] | null => {
    const r = rnd();
    if (allowNull && r < 0.15) return null;
    if (r < 0.35) return [];
    const at = T - Math.floor(rnd() * 1200);
    const left = pick([0, 10, 120, 600, Infinity]);
    return [at, left];
  };

  for (let i = 0; i < 10_000; i++) {
    const now = T + Math.floor((rnd() - 0.3) * 1200);
    const startS = pick([0, T - 900, T - 300]);
    const startMs = pick([null, "bad", startS * 1000]);
    const finishes = Array.from({ length: Math.floor(rnd() * 3) }, () =>
      pick([null, T - 100, T + 200, Infinity]));

    // 1. Main thread (threadEta) and turn (turnEta).
    const hasTr = rnd() >= 0.15;
    const idleAt = pick([0, T - 200, T + 50]);
    const trEta = randEtaArr(false)!;
    const tNow = idleAt ? Math.min(now, idleAt) : now;
    const refShown = refInherit(trEta, finishes, startS);
    const refSigned = trEta.length > 0 && trEta[1] === 0 &&
      refShown !== null && refShown.length > 0 &&
      etaFinish(refShown)! <= etaFinish(trEta)! + 1e-6;
    const wantThread = !hasTr || (refSigned && idleAt) ? []
      : refCell(refShown, startS ? startS * 1000 : null, tNow, false, null,
        refSigned);
    const mainPhase: EtaPhase = !hasTr ? { kind: "none" }
      : idleAt ? { kind: "idle", at: idleAt } : { kind: "live" };
    const ownMain = parseEtaReport(trEta);
    const inhMain = mainPhase.kind === "none" ? null
      : cells.inheritEta(ownMain, finishes, startS);
    const gotThread = cells.CELLS.eta(st, cells.etaShown(ownMain, inhMain,
      startS ? startS * 1000 : null, now, mainPhase));
    assert.deepEqual(gotThread, wantThread, `thread seed ${i}`);

    const wantTurn = !hasTr || !trEta.length || (trEta[1] === 0 && idleAt) ? []
      : refCell(trEta, startS ? startS * 1000 : null, tNow, false, null,
        trEta[1] === 0);
    const gotTurn = cells.CELLS.eta(st, cells.etaShown(ownMain, null,
      startS ? startS * 1000 : null, now, mainPhase));
    assert.deepEqual(gotTurn, wantTurn, `turn seed ${i}`);

    // 2. Agent row (agentCells).
    const rawAg = randEtaArr(true);
    const ownAg = parseEtaReport(rawAg);
    const useInh = rnd() < 0.6;
    const refAgShown = useInh ? refInherit(rawAg, finishes, startS || null)
      : rawAg;
    const inhAg = useInh ? cells.inheritEta(ownAg, finishes, startS || null)
      : null;
    const isStopped = rnd() < 0.25;
    const live = !isStopped && rnd() < 0.5;
    const lastEpoch = pick([null, 0, T - 400, T - 50]);
    const workEnd = pick([null, T - 300]);
    const end = live ? null : (lastEpoch ? lastEpoch : workEnd);
    const agSigned = rawAg !== null && rawAg.length > 0 && rawAg[1] === 0 &&
      refAgShown !== null && refAgShown.length > 0 &&
      etaFinish(refAgShown)! <= etaFinish(rawAg)! + 1e-6;
    const endless = refAgShown !== null && refAgShown.length > 0 &&
      refAgShown[1] === Infinity;
    const etaNow = end === null ? now : Math.min(now, end);
    const wantAgent = !live && (agSigned || endless) ? []
      : refCell(refAgShown, startMs, etaNow, isStopped, lastEpoch, agSigned);
    const etaEnd = isStopped && lastEpoch !== null
      ? (end === null ? lastEpoch : Math.min(end, lastEpoch)) : end;
    const agPhase: EtaPhase = rawAg === null && inhAg === null
      ? { kind: "none" }
      : live ? { kind: "live" } : { kind: "ended", at: etaEnd };
    const gotAgent = cells.CELLS.eta(st, cells.etaShown(ownAg, inhAg, startMs,
      now, agPhase));
    assert.deepEqual(gotAgent, wantAgent, `agent seed ${i}`);
  }
});

test("threadMode: main thread ranks wait before tool, then idle, then work",
  () => {
    const cases: readonly {
      name: string;
      tool_at: number;
      wait_at: number;
      idle_at: number;
      last_seen: number;
      want: ThreadMode;
    }[] = [
      { name: "all zero -> none",
        tool_at: 0, wait_at: 0, idle_at: 0, last_seen: 0,
        want: { kind: "none" } },
      { name: "last_seen alone -> work",
        tool_at: 0, wait_at: 0, idle_at: 0, last_seen: 100,
        want: { kind: "work", since: 100 } },
      { name: "idle_at beats last_seen",
        tool_at: 0, wait_at: 0, idle_at: 200, last_seen: 100,
        want: { kind: "idle", since: 200 } },
      { name: "tool_at beats idle_at and last_seen",
        tool_at: 300, wait_at: 0, idle_at: 200, last_seen: 100,
        want: { kind: "tool", since: 300 } },
      { name: "wait_at beats tool_at, idle_at and last_seen",
        tool_at: 300, wait_at: 400, idle_at: 200, last_seen: 100,
        want: { kind: "wait", since: 400 } },
    ];
    for (const c of cases) {
      assert.deepEqual(
        threadMode({
          ...EMPTY_TRANSCRIPT,
          tool_at: c.tool_at,
          wait_at: c.wait_at,
          idle_at: c.idle_at,
          last_seen: c.last_seen,
        }),
        c.want,
        c.name,
      );
    }
  });

test("agentThreadMode: running agent ranks wait before tool, then work", () => {
  const cases: readonly {
    name: string;
    usage: unknown;
    want: ThreadMode;
  }[] = [
    { name: "no transcript (eta null) -> none",
      usage: { eta: null, pending: [[100, "Bash"]], last_seen: 50 },
      want: { kind: "none" } },
    { name: "no pending calls, no last_seen -> work with null since",
      usage: { eta: [], pending: [], last_seen: null },
      want: { kind: "work", since: null } },
    { name: "no pending calls -> work from last_seen",
      usage: { eta: [], pending: [], last_seen: 50 },
      want: { kind: "work", since: 50 } },
    { name: "pending tools -> earliest tool stamp",
      usage: { eta: [], pending: [[200, "Read"], [150, "Bash"]], last_seen: 50 },
      want: { kind: "tool", since: 150 } },
    { name: "waiting tool beats other pending tool, earliest wait stamp",
      usage: {
        eta: [],
        pending: [[100, "Bash"], [250, "AskUserQuestion"], [200, "ExitPlanMode"]],
        last_seen: 50,
      },
      want: { kind: "wait", since: 200 } },
    { name: "unstamped pending call -> null since",
      usage: { eta: [], pending: [[null, "Bash"]], last_seen: 50 },
      want: { kind: "tool", since: null } },
  ];
  for (const c of cases) {
    assert.deepEqual(agentThreadMode(c.usage), c.want, c.name);
  }
});
