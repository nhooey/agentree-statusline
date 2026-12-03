---
state: proposed
observed-commit: e40aa03
touches:
  - plugin/src/band.ts
  - plugin/src/options_spec.ts
  - plugin/hooks/draw.tsx
  - plugin/test/rows.test.ts
---

# SM7 When a row is drawn, one function of live, place and phase

## Observed state

Whether a row is drawn is a function of `rows.<row>.live` (`never | running | always`) and band phase (`running | done`), but that decision table is written out in multiple places (`band.ts` for `opts.agents`, `rootDrawn`, and `phaseRows`, and `draw.tsx` for `accountedIn` and `rootedIn`).
`Live` is declared in `band.ts` and repeated as a literal union in `options_spec.ts`, while `rootDrawn` accepts `place` and `live` as `unknown`.

## Desired state

- `drawnIn(live: Live, phase: Phase): boolean` in `plugin/src/band.ts` is the single implementation of the `live x phase` visibility table, paired with `placedIn(places, row, place)` carrying the `"footer"` default.
- `Live` and `Place` are declared once in `plugin/src/options_spec.ts` and imported by `band.ts`, with `rootDrawn` properly typed.
- A 3x2 table test covers `drawnIn`, and `rows.test.ts` and `band.test.ts` pass unchanged.

## Transition

1. Export `Live` and `Place` once from `plugin/src/options_spec.ts` (via `tools/gen-spec.py` if generated) and import them in `plugin/src/band.ts`.
2. Add `drawnIn` and `placedIn` in `plugin/src/band.ts` and route all five call sites through them.
3. Add a 3x2 table test for `drawnIn` and verify `tests` and `typecheck` pass.
