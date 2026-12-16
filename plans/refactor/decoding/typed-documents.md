---
state: proposed
observed-commit: e40aa03
touches:
  - plugin/src/subagent_tasks.ts
  - plugin/src/band.ts
  - plugin/src/band_tree.ts
  - plugin/src/agent_row.ts
  - plugin/src/receipt.ts
  - plugin/hooks/register.tsx
  - plugin/types/index.d.ts
---

# RF3 The agent tasks and the figures document typed, decoded once

## Observed state

The figures document flows from `plugin/hooks/edges.ts` through the `status` atom to the band as an untyped `Dict`, forcing dozens of `as Dict` and `any` casts across `receipt.ts`, `band.ts`, `register.tsx`, and `sources.ts`.
`TreeTask` in `plugin/src/subagent_tasks.ts` holds `task`, `usage`, and `meta` as raw `Dict` values that are re-read with `ua`, `strOr`, and `pyGet` at every use.

## Desired state

- `Task`, `AgentUsage`, and `AgentMeta` are readonly typed structures produced by `taskOf` and `agentUsageOf` and held directly by `TreeTask`.
- `FiguresDoc` in `plugin/types/index.d.ts` describes the parts the band reads and is decoded once in `bandRows` / `treeInput` using `decodeTranscript`, `decodeLimits`, `decodeAgents`, and `decodeAccounting`.
- The on-wire JSON shape of the figures document is unchanged, and `typecheck` and `tests` pass with every fixture unchanged.

## Transition

1. Define readonly `Task`, `AgentUsage`, `AgentMeta`, and `FiguresDoc` types in `plugin/types/index.d.ts` and `plugin/src/subagent_tasks.ts`.
2. Add `decodeAgents` and `decodeAccounting` and decode the figures document once at the band entry points, removing `as Dict` casts from downstream readers.
3. Verify `typecheck` and `tests` pass with every fixture unchanged.
