---
state: proposed
observed-commit: e40aa03
touches:
  - plugin/hooks/plan_usage.ts
  - plugin/hooks/usage.ts
  - plugin/src/sources.ts
  - plugin/src/fetch_state.ts
---

# SM6 A reading fetched with backoff, one machine for every source

## Observed state

Three sources keep readings in the store and poll with their own fields, freshness checks, and backoff arithmetic:

- Plan usage (`plugin/hooks/plan_usage.ts`) tracks `reading`, `fetched_at`, `retry_at`, and `failures` with `backoffAfter` (120 s * 2^(n-1), max 3600 s, or `Retry-After`).
- Native, tracker, and OAuth sources (`plugin/src/sources.ts`) track `fetched_at`, `attempted_at`, `retry_at`, and `fail_count` with `refreshDue` and `failureCache` (2^n s, max 300 s).
- Credits (`plugin/hooks/usage.ts`) tracks `attempted_at` with fixed `CREDITS_TTL` and no backoff.

The freshness check `now - at < s && now >= at` is duplicated across `plan_usage.ts` and `usage.ts`.

## Desired state

- `plugin/src/fetch_state.ts` defines a pure `Fetched<R>` discriminated union (`cold`, `fresh`, `stale`, `backingOff`) with `fetchState(kept, now, freshFor)`, `afterFailure(kept, now, backoff)`, and one `within(at, now, s)` helper.
- Each source passes its own backoff function so both curves stay intact, and each source preserves its stored keys and field names through its codec.
- Existing `band.test.ts` and `sources.test.ts` cases pass unchanged alongside new `(kept, now) -> state` and `(state, failure) -> state` table tests.

## Transition

1. Create `plugin/src/fetch_state.ts` with `Fetched<R>`, `fetchState`, `afterFailure`, and `within`.
2. Migrate `plan_usage.ts`, `usage.ts`, and `sources.ts` to use `fetch_state.ts` without changing stored schemas or backoff curves.
3. Add table tests for `fetchState` and `afterFailure` and verify `tests` and `typecheck` pass.
