---
state: proposed
observed-commit: e40aa03
needs:
  - credential-kind
  - fetch-backoff
  - row-visibility
  - single-flight
  - fold-resume
  - fold-tuples
  - split-claude-records
  - typed-documents
  - py-accessors
---

# Refactor: typed lifecycles, one transition each, plain TypeScript

## Observed state

Several refactor slices (subagent status, parked folds, main turn lifecycle, thread mode, ETA reading, ETA linger, band boundaries, dead exports, `register.tsx` split, and receipt stamping) are already merged on `master`.
Remaining areas in `plugin/` still use positional tuples, boolean combinations, hand-rolled single flights, untyped `Dict` casts, Python-style `py*` accessors, and a monolithic `claude_records.ts`.

## Desired state

- Every entity that moves through states has a discriminated union or named record with one pure transition function (`next(state, event)`), and every predicate derives from that state rather than recomputing from raw inputs.
- Each state machine has a table-driven `(state, event) -> state` test suite.
- `py.ts` holds only byte-defining helpers under descriptive names; records are decoded once at the edge into typed shapes, and `pyGet`, `pyOr`, `pyTruthy`, and `pyDig` are gone.
- `claude_records.ts` is split along its section seams so no module except `spec.ts` exceeds roughly 900 lines.
- Every behaviour-preserving step keeps `tests` (including `generated` tree cleanliness) and `typecheck` passing with fixtures and goldens unchanged.
