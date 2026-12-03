---
state: proposed
observed-commit: e40aa03
touches:
  - plugin/src/claude_records.ts
  - plugin/src/records
---

# RF4 claude_records.ts split along its own sections

## Observed state

`plugin/src/claude_records.ts` is a large multi-section module combining prices, transcript record reading, tool spans, ETA reports, turn boundaries, agent files, inbox folding, the status-line pass, and the cost-line turns pass.

## Desired state

- Each section lives in its own focused module under `plugin/src/records/` (`prices.ts`, `read.ts`, `spans.ts`, `eta.ts`, `turns.ts`, `agents.ts`, `inbox.ts`, `transcript_fold.ts`, `turns_fold.ts`, plus `exact.ts`), importing only what it reads.
- After callers migrate off the temporary re-export facade, `claude_records.ts` is removed.
- All moves are behaviour-preserving with `typecheck` and `tests` (fixtures unchanged) passing.

## Transition

1. Extract each marked section of `plugin/src/claude_records.ts` into its target module under `plugin/src/records/` with a temporary re-export in `claude_records.ts`.
2. Update all importers to import directly from `plugin/src/records/*` and remove `plugin/src/claude_records.ts`.
3. Verify `typecheck` and `tests` pass with fixtures unchanged.
