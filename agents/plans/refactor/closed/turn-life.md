---
title: SM3 The main thread's turn, one state value and a step
state: implemented
kind: implementation
part-of: refactor
touches: [plugin/src/main_turn.ts, plugin/hooks/register.tsx, plugin/types/index.d.ts, plugin/test/main_turn.test.ts]
implemented-by: nhooey/agentree-statusline#162
cost: 4M tokens, $4, 0.4% of the weekly limit
---

# SM3 The main thread's turn, one state value and a step

## The flags, measured on `master` at 1ac59bc

The hooks keep the turn in four places, set by hand in each handler:

| State | Where (`register.tsx`) |
| --- | --- |
| `turnRunning` | module `let`, `:200` |
| `held` | atom, `:86` |
| `pending` `{text, before, filed?}` | module `let`, `:223` |
| `opened` (promptId, `""` for none) | module `let`, `:229` |

Set in `turn.start` (`:906`–`:920`), `turn.complete` (`:930`–`:965`),
`fileStart` (`:318`–`:338`), `forgetSession` (`:428`–`:441`); read by
`tick` (`:359`) for its pace and by `bandNow` (`:833`) and the
`PromptHint` render (`:1168`) as `isWorking || held`.

```mermaid
stateDiagram-v2
  [*] --> idle
  idle --> prompted: turn.start (main)
  prompted --> prompted: refresh, record without turnIndex (filed)
  prompted --> running: refresh shows the prompt's record (fileStart)
  prompted --> holding: turn.complete
  running --> holding: turn.complete
  holding --> idle: stamp settles + receiptHoldMs
  idle --> idle: turn.start / turn.complete with agentId (agentsChanged)
  holding --> prompted: turn.start before the hold ends
```

The session around it is a second machine: `startedFor` (`:387`),
`generation` (atom `:78`), the tick and clock loops (`:349`, `:368`)
stopping when the generation moves, and `forgetSession` on a switch.

## Problems

- Sixteen combinations of `turnRunning` × `held` × `pending` × `opened`
  for five states; nothing stops `turnRunning` with `pending === null`
  and `opened === ""` after a `/resume` mid-turn.
- A `turn.start` during a hold sets `held` false (`:914`), and the
  earlier stamp's `finally` (`:962`) sets it false again later: harmless
  today, unrepresented in any type.
- No test drives the handlers' sequencing: `fileStart` has none.

## Target

`plugin/src/main_turn.ts`, pure, holds the turn from `turn.start` to the
end of the hold on its rows:

- `type MainTurn = { kind: "idle"; hold } | { kind: "running"; hold;
  text; before; prompt: Prompt } | { kind: "held"; hold }`, where
  `Prompt = { kind: "unseen" } | { kind: "tentative"; id } | { kind:
  "filed"; id }`. `hold` numbers the last hold begun, in every state.
- `step(state, event): { state, effects }` over the events `start`,
  `read`, `complete`, `holdEnded` and `switch`, one switch ending in a
  `never` check, with two effects for the shell to run: `file` (the
  start line of the prompt a read found) and `stamp` (the receipt, then
  the end of hold `hold`).
- A read with a turn index files the prompt; one without files it
  tentatively, and a later read of a newer prompt files over it.
- A hold ends only on the `holdEnded` of its own number, so an earlier
  turn's timer never ends a later turn's hold. A `switch` sets any state
  idle.
- `running(state)` gives the tick its pace, and `rowsHeld(state)` whether
  the band keeps a done turn's rows.

`register.tsx` keeps one `let mainTurn: MainTurn`, moved only by
`move(event)`, which steps it and hands the effects to the handler that
runs them. `held` in `$.state` is the drawings' redraw trigger alone,
its value written from `rowsHeld(mainTurn)`.

```mermaid
stateDiagram-v2
  [*] --> idle
  idle --> running: start (prompt unseen)
  running --> running: read, newer prompt, no turn index (tentative)
  running --> running: read, newer prompt, turn index (filed)
  running --> held: complete (stamp, hold n)
  held --> idle: holdEnded n
  held --> running: start
  idle --> idle: holdEnded of another hold
  running --> idle: switch
  held --> idle: switch
```

## Tests

`plugin/test/main_turn.test.ts` covers each transition, and a
differential test drives a reference copy of the four flags and `step`
through seeded random event sequences, 2,000 seeds of 80 events: every
difference between them is one of the flags' illegal states, which
`step` leaves out. `band.test.ts` and the live cases are unchanged.
