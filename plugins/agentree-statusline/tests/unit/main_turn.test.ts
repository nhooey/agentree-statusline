// The main thread's turn (main_turn.ts): its transitions, and a
// differential test that drives the register's earlier flags, kept below
// as a reference copy, and `step` through the same random sequences of
// events and compares what each step shows.  Every difference must be one
// of the earlier flags' illegal states, which `step` leaves out, or one of
// the differences `step` makes on purpose (CLASSES).
import { test } from "node:test";
import assert from "node:assert/strict";
import { IDLE, rowsHeld, running, step } from "../../src/main_turn.ts";
import type { MainEvent, MainTurn, Step } from "../../src/main_turn.ts";

/** The steps of `events` from idle, each step's result in order. */
function run(events: readonly MainEvent[], from: MainTurn = IDLE): Step[] {
  const out: Step[] = [];
  let s = from;
  for (const e of events) {
    const r = step(s, e);
    out.push(r);
    s = r.state;
  }
  return out;
}

const last = (steps: readonly Step[]): Step => steps[steps.length - 1];

test("a turn runs from its start, holds its rows from its end, and goes " +
  "idle when its hold's timer runs out", () => {
  const [started, completed, ended] = run([
    { kind: "start", text: "Go on.", before: "p0" },
    { kind: "complete" },
    { kind: "holdEnded", hold: 1 },
  ]);
  assert.equal(running(started.state), true);
  assert.equal(rowsHeld(started.state), false);
  assert.equal(running(completed.state), false);
  assert.equal(rowsHeld(completed.state), true);
  assert.deepEqual(completed.effects, [{ kind: "stamp", prompt: "", hold: 1 }]);
  assert.deepEqual(ended.state, { kind: "idle", hold: 1 });
});

test("a read files the start line once a newer prompt is seen, " +
  "tentatively while its record has no turn index", () => {
  const steps = run([
    { kind: "start", text: "Go on.", before: "p0" },
    { kind: "read", promptId: "p0", turnIndex: 3 },
    { kind: "read", promptId: "p-notice", turnIndex: null },
    { kind: "read", promptId: "p-notice", turnIndex: null },
    { kind: "read", promptId: "p-next", turnIndex: 366 },
    { kind: "read", promptId: "p-later", turnIndex: 367 },
    { kind: "complete" },
  ]);
  assert.deepEqual(steps.map((s) => s.effects), [
    [], [],
    [{ kind: "file", text: "Go on.", prompt: "p-notice" }],
    [],
    [{ kind: "file", text: "Go on.", prompt: "p-next" }],
    [],
    [{ kind: "stamp", prompt: "p-next", hold: 1 }],
  ]);
});

test("an earlier turn's hold timer does not end a later turn's hold", () => {
  const steps = run([
    { kind: "start", text: "a", before: "" },
    { kind: "complete" },
    { kind: "start", text: "b", before: "" },
    { kind: "complete" },
    { kind: "holdEnded", hold: 1 },
    { kind: "holdEnded", hold: 2 },
  ]);
  assert.equal(rowsHeld(steps[4].state), true);
  assert.deepEqual(last(steps).state, { kind: "idle", hold: 2 });
});

test("a read during the hold files the start line a read while the turn " +
  "ran did not, and changes no prompt a turn.complete bills", () => {
  const steps = run([
    { kind: "start", text: "a", before: "p0" },
    { kind: "read", promptId: "p1", turnIndex: null },
    { kind: "complete" },
    { kind: "read", promptId: "p2", turnIndex: 4 },
    { kind: "read", promptId: "p3", turnIndex: 5 },
    { kind: "complete" },
  ]);
  assert.deepEqual(steps[2].effects, [{ kind: "stamp", prompt: "p1",
    hold: 1 }]);
  assert.deepEqual(steps[3].effects,
    [{ kind: "file", text: "a", prompt: "p2" }]);
  assert.deepEqual(steps[4].effects, []);
  assert.deepEqual(steps[5].effects, [{ kind: "stamp", prompt: "",
    hold: 2 }]);
});

test("a turn.complete before any read files its start line from the " +
  "hold's first read", () => {
  const steps = run([
    { kind: "start", text: "Go on.", before: "p0" },
    { kind: "complete" },
    { kind: "read", promptId: "p0", turnIndex: 3 },
    { kind: "read", promptId: "p1", turnIndex: 4 },
  ]);
  assert.deepEqual(steps[1].effects, [{ kind: "stamp", prompt: "", hold: 1 }]);
  assert.deepEqual(steps[2].effects, []);
  assert.deepEqual(steps[3].effects,
    [{ kind: "file", text: "Go on.", prompt: "p1" }]);
  assert.equal(rowsHeld(steps[3].state), true);
});

test("in the hold a record with no turn index files tentatively, and a " +
  "later one with a turn index files over it", () => {
  const steps = run([
    { kind: "start", text: "a", before: "p0" },
    { kind: "complete" },
    { kind: "read", promptId: "p-notice", turnIndex: null },
    { kind: "read", promptId: "p-next", turnIndex: 5 },
    { kind: "read", promptId: "p-later", turnIndex: 6 },
  ]);
  assert.deepEqual(steps.slice(2).map((s) => s.effects), [
    [{ kind: "file", text: "a", prompt: "p-notice" }],
    [{ kind: "file", text: "a", prompt: "p-next" }],
    [],
  ]);
});

test("a read after the hold, or in a later turn.complete's hold with no " +
  "turn.start between, files nothing", () => {
  const ended = run([
    { kind: "start", text: "a", before: "p0" },
    { kind: "complete" },
    { kind: "holdEnded", hold: 1 },
    { kind: "read", promptId: "p1", turnIndex: 4 },
  ]);
  assert.deepEqual(last(ended).effects, []);
  const later = run([
    { kind: "start", text: "a", before: "p0" },
    { kind: "complete" },
    { kind: "complete" },
    { kind: "read", promptId: "p1", turnIndex: 4 },
  ]);
  assert.deepEqual(last(later).effects, []);
  const switched = run([
    { kind: "start", text: "a", before: "p0" },
    { kind: "complete" },
    { kind: "switch" },
    { kind: "read", promptId: "p1", turnIndex: 4 },
  ]);
  assert.deepEqual(last(switched).effects, []);
});

test("a load that finds a receipt missing holds the rows while it stamps " +
  "it, from idle only, and files nothing", () => {
  const steps = run([
    { kind: "missed" },
    { kind: "read", promptId: "p1", turnIndex: 4 },
    { kind: "missed" },
    { kind: "holdEnded", hold: 1 },
  ]);
  assert.deepEqual(steps[0].effects, [{ kind: "stamp", prompt: "", hold: 1 }]);
  assert.equal(rowsHeld(steps[0].state), true);
  assert.deepEqual(steps[1].effects, []);
  assert.deepEqual(steps[2], { state: steps[1].state, effects: [] });
  assert.deepEqual(last(steps).state, { kind: "idle", hold: 1 });
  const during = run([
    { kind: "start", text: "a", before: "" },
    { kind: "missed" },
  ]);
  assert.equal(running(last(during).state), true);
  assert.deepEqual(last(during).effects, []);
});

test("a session switch ends a running turn or a hold, and the hold's " +
  "timer then changes nothing", () => {
  const steps = run([
    { kind: "start", text: "a", before: "" },
    { kind: "complete" },
    { kind: "switch" },
    { kind: "holdEnded", hold: 1 },
    { kind: "start", text: "b", before: "" },
    { kind: "switch" },
  ]);
  assert.deepEqual(steps[2].state, { kind: "idle", hold: 1 });
  assert.deepEqual(steps[3].state, { kind: "idle", hold: 1 });
  assert.deepEqual(last(steps).state, { kind: "idle", hold: 1 });
});

// The reference: register.tsx's flags as they were before main_turn.ts,
// each handler's assignments copied in order.  `held` is `$.state`'s, one
// per session; a hold timer writes it in the session current as it fires.

type Pending = { text: string; before: unknown; filed?: string };

class Flags {
  turnRunning = false;
  held = new Map<number, boolean>();
  session = 0;
  pending: Pending | null = null;
  opened = "";

  heldNow(): boolean {
    return this.held.get(this.session) ?? false;
  }

  /** on('turn.start') for the main thread. */
  start(text: string, promptId: unknown): void {
    this.turnRunning = true;
    this.held.set(this.session, false);
    this.pending = { text, before: promptId ?? "" };
    this.opened = "";
  }

  /** fileStart: the prompt text and id filed, or null. */
  read(promptId: unknown, turnIndex: unknown): [string, string] | null {
    const tr = { prompt_id: promptId, turn_index: turnIndex };
    if (!this.pending || !tr.prompt_id ||
        tr.prompt_id === this.pending.before) return null;
    if (typeof tr.prompt_id !== "string" ||
        tr.prompt_id === this.pending.filed) {
      return null;
    }
    this.opened = tr.prompt_id;
    const text = this.pending.text;
    if (tr.turn_index === null || tr.turn_index === undefined) {
      this.pending = { ...this.pending, filed: tr.prompt_id };
    } else {
      this.pending = null;
    }
    return [text, tr.prompt_id];
  }

  /** on('turn.complete') for the main thread: the prompt it bills. */
  complete(): string {
    this.turnRunning = false;
    this.held.set(this.session, true);
    const seen = this.opened;
    this.opened = "";
    return seen;
  }

  /** The `.finally` of turn.complete's stamp, after receiptHoldMs. */
  holdEnded(): void {
    this.held.set(this.session, false);
  }

  /** start() finding another session: forgetSession. */
  switchTo(session: number): void {
    this.session = session;
    this.turnRunning = false;
    this.pending = null;
    this.opened = "";
  }
}

/** mulberry32: a seeded PRNG giving floats in [0, 1). */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** What one step shows outside the turn's own state: whether the band
 * holds a done turn's rows, whether the tick runs at a turn's pace, the
 * start line filed, and the prompt a turn.complete bills. */
type Shown = { held: boolean; running: boolean;
  filed: [string, string] | null; billed: string | null };

/** The illegal states of the earlier flags that `step` leaves out, and
 * where `step` does otherwise on purpose: switchEndsHold, since the turn
 * is the process's and not the session's, so a switch ends its hold; and
 * missedHold, the hold a load's stamp of a missed receipt begins, which
 * the flags had none of. */
const CLASSES = {
  staleTimer: "an earlier turn's hold timer ended a later turn's hold",
  heldOverSwitch: "a session switched back to kept a hold no timer ended",
  switchEndsHold: "a session switched back to before its hold's timer " +
    "ran kept the hold, which `step` ends at the switch",
  filedAfterHold: "a read after the turn's hold, or in a later " +
    "turn.complete's, filed a start line from the pending prompt",
  missedHold: "a load stamping a missed receipt held no rows",
  openedAfterComplete: "a read after turn.complete set the prompt the " +
    "next turn.complete billed",
} as const;
type Class = keyof typeof CLASSES;

/** One random sequence of `n` events, through both the flags and `step`:
 * each step's difference by class, or a failure naming the step. */
function differential(seed: number, n: number, found: Map<Class, number>):
  void {
  const rand = prng(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)];
  const ids: readonly unknown[] = ["p1", "p2", "p3", "p4", "", undefined, 7];
  const indexes: readonly unknown[] = [null, undefined, 0, 12];
  const old = new Flags();
  let s: MainTurn = IDLE;
  // The holds begun and not yet timed out, by `step`'s number.
  let timers: number[] = [];
  // What the history excuses, for the classes that outlast their step.
  let staleCleared = false;
  let sinceSwitch = false;
  let openedLate = false;
  // Whether the running turn's hold is over, or a later turn.complete
  // with no turn.start between began another, and the turn's own hold.
  let holdOver = false;
  let turnHold: number | null = null;
  // The session each hold began in, each session's latest hold, and the
  // sessions whose `held` a timer left true: their latest hold's timer
  // fired while another session was current.
  const holdIn = new Map<number, number>();
  const latestHold = new Map<number, number>();
  const stuck = new Set<number>();
  // The holds a missed receipt began, which the flags have no timer for.
  const missedHolds = new Set<number>();
  const trace: string[] = [];
  for (let i = 0; i < n; i++) {
    const r = rand();
    let e: MainEvent;
    if (r < 0.14) {
      e = { kind: "start", text: pick(["a", "b", "c"]),
        before: pick(["p1", "p2", "p3"]) };
    } else if (r < 0.53) {
      e = { kind: "read", promptId: pick(ids), turnIndex: pick(indexes) };
    } else if (r < 0.66) {
      e = { kind: "complete" };
    } else if (r < 0.71) {
      e = { kind: "missed" };
    } else if (r < 0.92) {
      if (timers.length === 0) continue;
      const k = Math.floor(rand() * timers.length);
      e = { kind: "holdEnded", hold: timers[k] };
      timers = timers.filter((_, j) => j !== k);
    } else {
      e = { kind: "switch" };
    }
    trace.push(JSON.stringify(e));
    const heldBefore = old.heldNow();
    let oldShown: Shown;
    switch (e.kind) {
      case "start":
        old.start(e.text, e.before);
        oldShown = { held: old.heldNow(), running: old.turnRunning,
          filed: null, billed: null };
        staleCleared = false;
        sinceSwitch = false;
        openedLate = false;
        holdOver = false;
        turnHold = null;
        stuck.delete(old.session);
        break;
      case "read": {
        const filed = old.read(e.promptId, e.turnIndex);
        if (filed && !old.turnRunning) openedLate = true;
        oldShown = { held: old.heldNow(), running: old.turnRunning, filed,
          billed: null };
        break;
      }
      case "complete": {
        const billed = old.complete();
        oldShown = { held: old.heldNow(), running: old.turnRunning,
          filed: null, billed };
        break;
      }
      case "missed":
        oldShown = { held: old.heldNow(), running: old.turnRunning,
          filed: null, billed: null };
        break;
      case "holdEnded": {
        if (missedHolds.has(e.hold)) {
          oldShown = { held: old.heldNow(), running: old.turnRunning,
            filed: null, billed: null };
          break;
        }
        const began = holdIn.get(e.hold);
        if (began !== undefined && began !== old.session &&
            latestHold.get(began) === e.hold) {
          stuck.add(began);
        }
        old.holdEnded();
        stuck.delete(old.session);
        if (heldBefore && s.kind === "held" && e.hold !== s.hold) {
          staleCleared = true;
        }
        if (e.hold === turnHold) holdOver = true;
        oldShown = { held: old.heldNow(), running: old.turnRunning,
          filed: null, billed: null };
        break;
      }
      case "switch":
        old.switchTo((old.session + 1 + Math.floor(rand() * 2)) % 3);
        oldShown = { held: old.heldNow(), running: old.turnRunning,
          filed: null, billed: null };
        sinceSwitch = true;
        openedLate = false;
        break;
    }
    const next = step(s, e);
    const file = next.effects.find((f) => f.kind === "file");
    const stamp = next.effects.find((f) => f.kind === "stamp");
    if (stamp?.kind === "stamp" && e.kind === "missed") {
      timers.push(stamp.hold);
      missedHolds.add(stamp.hold);
    } else if (stamp?.kind === "stamp") {
      timers.push(stamp.hold);
      holdIn.set(stamp.hold, old.session);
      latestHold.set(old.session, stamp.hold);
      stuck.delete(old.session);
      if (turnHold === null) turnHold = stamp.hold;
      else holdOver = true;
    }
    const newShown: Shown = { held: rowsHeld(next.state),
      running: running(next.state),
      filed: file?.kind === "file" ? [file.text, file.prompt] : null,
      billed: stamp?.kind === "stamp" ? stamp.prompt : null };
    const at = () => `seed ${seed}, step ${i}: ` + trace.join(" ");
    assert.equal(newShown.running, oldShown.running, at());
    const classes: Class[] = [];
    const inMissed = next.state.kind === "held" &&
      missedHolds.has(next.state.hold);
    if (newShown.held !== oldShown.held) {
      if (newShown.held && inMissed) classes.push("missedHold");
      else if (newShown.held && staleCleared) classes.push("staleTimer");
      else if (oldShown.held && sinceSwitch && stuck.has(old.session)) {
        classes.push("heldOverSwitch");
      } else if (oldShown.held && sinceSwitch &&
          timers.includes(latestHold.get(old.session) ?? -1)) {
        classes.push("switchEndsHold");
      } else assert.fail("held differs, " + at());
    }
    if (JSON.stringify(newShown.filed) !== JSON.stringify(oldShown.filed)) {
      assert.equal(newShown.filed, null, at());
      assert.equal(old.turnRunning, false, at());
      assert.equal(holdOver, true, at());
      classes.push("filedAfterHold");
    }
    if (e.kind === "missed" && newShown.billed !== oldShown.billed) {
      assert.equal(newShown.billed, "", at());
      assert.equal(inMissed, true, at());
      classes.push("missedHold");
    } else if (newShown.billed !== oldShown.billed) {
      assert.equal(newShown.billed, "", at());
      assert.equal(openedLate, true, at());
      classes.push("openedAfterComplete");
    }
    if (e.kind === "complete") {
      staleCleared = false;
      sinceSwitch = false;
      openedLate = false;
    }
    for (const c of classes) found.set(c, (found.get(c) ?? 0) + 1);
    s = next.state;
  }
}

test("step shows what the earlier flags showed, but for their illegal " +
  "states", (t) => {
  const found = new Map<Class, number>();
  for (let seed = 1; seed <= 2000; seed++) differential(seed, 80, found);
  for (const c of Object.keys(CLASSES) as Class[]) {
    t.diagnostic(`${JSON.stringify(c)}: ${found.get(c) ?? 0} steps ` +
      `(${JSON.stringify(CLASSES[c])})`);
    // Each class is reached, so the sequences reach every illegal state.
    assert.ok((found.get(c) ?? 0) > 0, `never reached: ${JSON.stringify(c)}`);
  }
});
