// The main thread's turn, from turn.start to the end of the hold on its
// rows: one state value and the one function that moves it.
//
//   idle ──start──▶ running(unseen) ──read, no turn index──▶ running(tentative)
//                      │   └──────────read, turn index──────▶ running(filed)
//                      └──complete──▶ held(hold n, the turn's prompt)
//   held(hold n, unseen) ──read, no turn index──▶ held(hold n, tentative)
//        and tentative  ──read, turn index────▶ held(hold n, filed)
//   held(hold n) ──hold n ends──▶ idle
//   held ──complete──▶ held(hold n+1, none)
//   idle ──missed──▶ held(hold n, none)
//   any ──switch──▶ idle
//
// While a turn runs, the prompt it opened with is unseen until a read of
// the transcript shows a newer prompt record than the one before it, which
// files the turn's start line under the prompt's text.  A record with no
// turn index files it tentatively: a task notification queued while idle
// is written just before the prompt that opens the turn, with no
// turnPosition of its own, so a later record that has one files over it.
// Through the hold that follows, a read files it the same way, for a turn
// too short for any read while it ran to see its prompt.  The prompt the
// turn bills is the one turn.complete found, and a read changes it no
// more.  A record with no turn index read in the hold is in a current
// transcript almost always the turn's own, since there a task
// notification with none opens no turn (claude_records.ts, turnOpens).
// turn.complete holds the band's
// 🎤 and 🎮 rows until the turn's receipt is stamped and a second more;
// the hold ends only by the timer of the turn.complete that began it, each
// hold numbered, so an earlier turn's timer never ends a later one's.  A
// load that finds the last turn's receipt missing holds the rows the same
// way while it stamps it (missed).  Pure: register.tsx runs the effects.

/** How far a turn has found the prompt it opened with. */
export type Prompt =
  | { readonly kind: "unseen" }
  | { readonly kind: "tentative"; readonly id: string }
  | { readonly kind: "filed"; readonly id: string };

/** The prompt a turn opened with, whose start line a read files. */
export type Opening = {
  /** The prompt's text, the start line's key. */
  readonly text: string;
  /** The transcript's newest prompt id as the turn opened, which the
   * prompt's own must differ from. */
  readonly before: string;
  readonly prompt: Prompt };

/** The main thread's turn.  `hold` numbers the last hold begun, in every
 * state, so a hold's timer is told from a later one's.  A held turn's
 * `opening` is null where it has nothing left to file: no turn.start
 * opened what it holds (a second turn.complete with none between, or a
 * receipt a load found missing). */
export type MainTurn =
  | { readonly kind: "idle"; readonly hold: number }
  | { readonly kind: "running"; readonly hold: number;
      readonly opening: Opening }
  | { readonly kind: "held"; readonly hold: number;
      readonly opening: Opening | null };

export type MainEvent =
  /** turn.start of the main thread, with the newest prompt id the last
   * status document held. */
  | { readonly kind: "start"; readonly text: string;
      readonly before: string }
  /** A status document read, with its transcript's newest prompt id and
   * that prompt's turn index, as the document holds them. */
  | { readonly kind: "read"; readonly promptId: unknown;
      readonly turnIndex: unknown }
  /** turn.complete of the main thread. */
  | { readonly kind: "complete" }
  /** A load found the last finished turn with no receipt (stampMissed). */
  | { readonly kind: "missed" }
  /** The timer of hold `hold` has run out. */
  | { readonly kind: "holdEnded"; readonly hold: number }
  /** The session switched under the process. */
  | { readonly kind: "switch" };

export type MainEffect =
  /** File the start line of the prompt `text` from the record `prompt`. */
  | { readonly kind: "file"; readonly text: string; readonly prompt: string }
  /** Stamp the receipt of the turn that opened with `prompt` ("" where no
   * read saw it), then end hold `hold` once the hold's time has passed. */
  | { readonly kind: "stamp"; readonly prompt: string;
      readonly hold: number };

export type Step = { readonly state: MainTurn;
  readonly effects: readonly MainEffect[] };

export const IDLE: MainTurn = { kind: "idle", hold: 0 };

const stay = (state: MainTurn): Step => ({ state, effects: [] });

/** Whether a turn runs: the tick's faster pace. */
export const running = (s: MainTurn): boolean => s.kind === "running";

/** Whether the band keeps a done turn's rows. */
export const rowsHeld = (s: MainTurn): boolean => s.kind === "held";

/** The prompt a running turn opened with, as a read found it; "" for
 * none.  A held turn's was billed as it completed. */
const promptOf = (s: MainTurn): string =>
  s.kind === "running" && s.opening.prompt.kind !== "unseen"
    ? s.opening.prompt.id : "";

/** `opening` as a read of `promptId` with `turnIndex` finds it, or null
 * where the read files nothing. */
function found(opening: Opening, promptId: unknown, turnIndex: unknown):
  Opening | null {
  const { prompt } = opening;
  if (prompt.kind === "filed") return null;
  if (typeof promptId !== "string" || promptId === "" ||
      promptId === opening.before ||
      (prompt.kind === "tentative" && promptId === prompt.id)) {
    return null;
  }
  return { ...opening, prompt: turnIndex === null || turnIndex === undefined
    ? { kind: "tentative", id: promptId } : { kind: "filed", id: promptId } };
}

/** `state` moved by `event`, and what the shell must do for it. */
export function step(state: MainTurn, event: MainEvent): Step {
  switch (event.kind) {
    case "start":
      return stay({ kind: "running", hold: state.hold, opening: {
        text: event.text, before: event.before, prompt: { kind: "unseen" } } });
    case "read": {
      if (state.kind === "idle" || state.opening === null) return stay(state);
      const opening = found(state.opening, event.promptId, event.turnIndex);
      if (opening === null || opening.prompt.kind === "unseen") {
        return stay(state);
      }
      return { state: { ...state, opening },
        effects: [{ kind: "file", text: opening.text,
          prompt: opening.prompt.id }] };
    }
    case "complete": {
      const hold = state.hold + 1;
      return { state: { kind: "held", hold,
          opening: state.kind === "running" ? state.opening : null },
        effects: [{ kind: "stamp", prompt: promptOf(state), hold }] };
    }
    case "missed": {
      if (state.kind !== "idle") return stay(state);
      const hold = state.hold + 1;
      return { state: { kind: "held", hold, opening: null },
        effects: [{ kind: "stamp", prompt: "", hold }] };
    }
    case "holdEnded":
      return stay(state.kind === "held" && state.hold === event.hold
        ? { kind: "idle", hold: state.hold } : state);
    case "switch":
      return stay({ kind: "idle", hold: state.hold });
  }
  const unknown: never = event;
  throw new Error(`unknown event ${JSON.stringify(unknown)}`);
}
