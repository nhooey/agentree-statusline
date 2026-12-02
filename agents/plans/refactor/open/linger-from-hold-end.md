---
title: SM1c An agent lingers past its ETA's run-out
state: proposed
kind: implementation
part-of: refactor
needs: [agent-status, thread-mode]
touches: [plugin/src/agent_lifecycle.ts, plugin/src/band_tree.ts, plugin/src/options_spec.ts, plugin/test/agent_lifecycle.test.ts, plugin/test/band_tree.test.ts, docs/layout.md, docs/options.md]
cost: 1M tokens, $1, 0.1% of the weekly limit
---

# SM1c An agent lingers past its ETA's run-out

Changes behaviour and the documented design: an agent parked on its ETA
goes from the tree the moment the ETA runs out, and this node gives it
the `finished-within` grace every other finished row gets.

Line numbers are measured on `master` at 521de63.

## The problem

A `completed` agent is parked, `live` and not `ended`, while its ETA has
time left (`lifecycle`, `agent_lifecycle.ts:77`; `etaLeft`, `:143`).
Once the ETA runs out it has ended, and `forestOf`
(`band_tree.ts:604`) draws it only while
`lingers(lc.end, now, linger)` holds (the call at `:629`, `lingers` at
`:392`–`:395`). `lc.end` is the agent's last record, `last_seen` else
`last_epoch` (`agent_lifecycle.ts:79`–`:80`), and an agent waiting on
its ETA writes none.

So an agent whose last record is older than `finished-within` goes the
moment its ETA runs out, its row and, through `drawnAgents` and
`pruneFolds`, its fold with it. It never stands ⚫ for `finished-within`
seconds, as `band_tree.ts`'s header says a finished row does, and as
SM1's diagram has it (`ended --> [*]: linger seconds after`).

The failing input, at `NOW` with `finished-within` at 120 seconds: a
`completed` agent, `last_seen` `NOW - 3000`, no background task, `eta`
`[NOW - 3000, 2990]`. Its ETA ran out at `NOW - 10`; `drawnAgents`
leaves it out and `pruneFolds` drops its fold. Eleven seconds earlier,
still parked, it is drawn.

The other holds need nothing:

- A background task's close time is the stamp of the record that closes
  it (`bgStep`, `claude_records.ts:1100`–`:1105`), and that stamp also
  sets `lastSeen` (`:1972`, before `scanBackground` at `:1978`). A record
  with no stamp deletes the task without moving `lastSeen`, and leaves
  no close time to count from. Either way, no close is later than the
  agent's last record.
- An agent held by one under it at work stays drawn over that agent
  while it lingers (`forestOf`).

The docs define the grace from the last record, so this is a design
change, not only a code one: `docs/layout.md:222` ("for
`finished-within` seconds after its last record"), `docs/options.md:216`
and `finished-within`'s doc in `options_spec.ts:138`.

## Target

- One function in `agent_lifecycle.ts`, `etaRunOut(eta)`, reads an ETA
  report's run-out: `etaFinish` (`claude_records.ts:1312`) of a report
  that gave time left, on the reports `etaLeft` (`agent_lifecycle.ts:143`)
  accepts today
  (an array of at least two, `Number()` of each, `left > 0`, ∞
  included), and null for any other report or a sum that is not a
  number. The ETA's checks live there alone, as the refactor's goal 2
  asks and SM8 builds on.
- `etaLeft` goes: a `completed` agent is parked on its ETA where
  `etaRunOut(eta) > now`, the same answer as today.
- `Lifecycle` gains `heldUntil: number | null`: `etaRunOut(eta)` for a
  `completed` agent, null for every other, a `failed` or `killed` one
  with ETA left included. A `completed` agent at ∞ is parked and never
  ends, so its ∞ is never read.
- `forestOf` lingers an ended agent from the later of `lc.end` and
  `lc.heldUntil`, a missing one counting as the other; `lingers` itself
  is unchanged.
- `Lifecycle.end` stays the last record. So 🛫's time since
  (`stateSince`, `agent_row.ts:174`; `docs/layout.md:610`), the turn
  check in `stampedSplit`'s `ran` (`band_tree.ts:723`–`:736`) and
  `agent_lifecycle.test.ts:303`–`:323` are unchanged.
- The field lives in `lifecycle()`, so the row's calls
  (`agent_row.ts:274`, `:350`) get it too, and there is one lifecycle.
- A row still finishes at its last record, an agent's or the one that
  closed a shell or Monitor, as ⚫'s time since says
  (`docs/layout.md:610`). `finished-within` counts from that finish or,
  for an agent parked on its ETA, from the ETA's run-out where that is
  later, so a reload does not start it again. `docs/layout.md:222`,
  `docs/options.md:216` and the option's doc in `options_spec.ts:138`
  say so; `docs/layout.md:610` stands as it is.

## Checks

- `band_tree.test.ts`: the failing input is drawn ⚫ and keeps its fold
  10 seconds after its ETA runs out, and goes `finished-within` seconds
  after it.
- `band_tree.test.ts`, for "the later of": a `completed` agent, no
  background task, `last_seen` `NOW - 30`, `eta` `[NOW - 600, 300]`
  (it ran out at `NOW - 300`, and the agent overran it and finished),
  is drawn at `NOW` with `finished-within` at 120. Counting from
  `heldUntil ?? end` would drop it.
- `band_tree.test.ts`: a `failed` and a `killed` agent with ETA left, ∞
  or ending in the future, and a `completed` one with a malformed ETA
  (too short, non-numeric, left ≤ 0), each last seen 3000 seconds ago,
  are not drawn.
- `agent_lifecycle.test.ts`: `heldUntil` is the ETA's run-out exactly
  for a `completed` agent with a report `etaRunOut` accepts, and null
  otherwise; parked agrees with the old `etaLeft` over the random
  reports the suite draws.
- The tree cases and goldens change only where an agent's ETA ran out
  within `finished-within` of the case's clock; the PR lists each.
