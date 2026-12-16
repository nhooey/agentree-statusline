---
state: proposed
observed-commit: e40aa03
touches:
  - plugin/hooks/session.ts
  - plugin/hooks/senders.ts
  - plugin/hooks/configuration.ts
  - plugin/hooks/calibration.ts
  - plugin/hooks/plan_usage.ts
  - plugin/hooks/usage.ts
  - plugin/hooks/engine.ts
  - plugin/hooks/inbox.ts
  - plugin/hooks/flight.ts
---

# SM11 Single flights and stamped caches, each written once

## Observed state

Single-flight async deduplication is hand-rolled across six sites (`refresh` in `session.ts`, `agentsNow` in `senders.ts`, `configuration.ts`, `plan_usage.ts`, `usage.ts`, and `calibration.ts`) using separate promise and boolean flags that can disagree.
File-stamp cache keys (`size + ':' + mtimeMs`) are duplicated across `engine.ts`, `inbox.ts`, and `calibration.ts`, while `githubKept`, `pricedKept`, and `foldSaved` grow unbounded for the lifetime of the load.

## Desired state

- `plugin/hooks/flight.ts` provides `singleFlight(fn)` (join in-flight call) and `coalesce(fn)` (join and run once more if called during flight), used by all six sites.
- Every stamped cache uses a shared `fileStamp(stat)` helper and bounded LRU `keep` where entries can go stale.
- A table test covers `coalesce` (idle, one call, call during flight, two calls during flight), and `band.test.ts` passes unchanged.

## Transition

1. Add `plugin/hooks/flight.ts` with `singleFlight`, `coalesce`, and `fileStamp`.
2. Replace the six hand-rolled single flights and duplicate stamp builders across `plugin/hooks/`, bounding staleable caches with `keep`.
3. Add table tests for `coalesce` and verify `tests` and `typecheck` pass.
