---
state: proposed
observed-commit: e40aa03
needs:
  - split-claude-records
touches:
  - plugin/src/claude_records.ts
  - plugin/src/main_fold.ts
  - plugin/src/agent_fold.ts
---

# SM2 The fold states as named records with pure transitions

## Observed state

Three per-thread state machines inside the transcript and agent folds are stored as positional tuples and mutated in place: `EtaState` (`liveEta`), `SpanState` (`agentSpan`, `closeAgentSpan`), and `TurnGate` (`turnOpens`, `inFlightAfter`).
`TurnGate` packs four flags (sixteen combinations for about five real states), and `main_fold.ts`, `agent_fold.ts`, and `claude_records.ts` copy or clone each tuple field by index.

## Desired state

- `EtaState`, `Span` (`closed` or `open`), and `TurnGate` (`{ index, phase: "idle" | "answering" | "between" | "ended", seen }`) are named records or discriminated unions.
- `liveEta`, `agentSpan`, and `turnOpens` are pure transitions returning the next state, and the folds store the returned values without in-place mutation.
- `main_fold.ts` and `agent_fold.ts` serialize each record through an explicit codec to the existing on-disk array format so `fold-saves.json` and saved folds remain byte-compatible.
- `claude_records.test.ts` tests `liveEta`, `agentSpan`, and `turnOpens` as `(state, record) -> state` tables.

## Transition

1. Replace the positional tuple types with named records/unions and pure transition functions in `plugin/src/records/` (after `split-claude-records`).
2. Add explicit array codecs in `plugin/src/main_fold.ts` and `plugin/src/agent_fold.ts` preserving saved-fold compatibility.
3. Convert `claude_records.test.ts` cases for `liveEta`, `agentSpan`, and `turnOpens` to transition tables and verify `tests` and `typecheck` pass.
