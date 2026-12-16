# Refactor

Behaviour-preserving refactoring of `plugin/` into typed state machines, explicit module seams, and plain TypeScript decoding.

## Domains

- `state-machines/`: pure discriminated-union lifecycles, row visibility, fetch backoff, credential classification, and single-flight/cache helpers.
- `folds/`: shared incremental file-fold I/O and named-record fold transitions.
- `decoding/`: splitting `claude_records.ts`, typing the figures document and agent tasks, and retiring Python-port `py*` accessors.
