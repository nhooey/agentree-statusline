---
state: proposed
observed-commit: e40aa03
needs:
  - typed-documents
  - split-claude-records
touches:
  - plugin/src
  - plugin/hooks
---

# RF6 Records decoded once, and the py accessors gone

## Observed state

Ported modules in `plugin/src`, `plugin/hooks`, and `plugin/tools` read records and documents through hundreds of Python-compatibility accessors (`pyGet`, `pyTruthy`, `pyOr`, `pyStr`, `pyStrip`, `pyDig`, `pyLen`, `pySlice`, `pyRstrip`, `pyHas`, `pyIsDigit`).
Each call site re-interprets `unknown` record fields dynamically instead of reading typed views.

## Desired state

- Each reader edge decodes raw records once into small typed views (`UserRec`, `AssistantRec`, `SystemRec`, `ToolUse`, `ToolResult`) with any empty-collection truthiness coercions made explicit and tested.
- `pyGet`, `pyOr`, `pyTruthy`, `pyDig`, and `pyHas` are deleted; `pyLen`, `pySlice`, `pyStrip`, and similar helpers become `exact.ts` functions only where code-point or `isspace` semantics affect output bytes, and plain TypeScript string methods elsewhere.
- `rg 'pyGet|pyOr|pyTruthy|pyDig' plugin/` returns no matches, and `typecheck` and `tests` pass with fixtures unchanged.

## Transition

1. Migrate one module per PR, smallest first (`credits.ts`, `spending.ts`, `subagent_tasks.ts`, `agent_message.ts`, `claude_sources.ts`, `sources.ts`, then `records/*`), decoding records at each reader boundary and driving `py*` calls to zero per module.
2. Delete the retired `py*` accessors once no callers remain and move any remaining byte-exact helpers to `exact.ts`.
3. Verify `tests`, `typecheck`, and the zero-match `rg` check pass.
