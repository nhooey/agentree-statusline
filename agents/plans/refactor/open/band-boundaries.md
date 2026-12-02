---
title: RF7 The band's modules, each one job
state: proposed
kind: implementation
part-of: refactor
needs: [agent-status, eta-reading, linger-from-hold-end]
touches: [plugin/src/band.ts, plugin/src/band_tree.ts, plugin/src/cells.ts, plugin/src/agent_row.ts]
cost: 4M tokens, $4, 0.4% of the weekly limit
---

# RF7 The band's modules, each one job

## The modules

Measured on `master` at c1d22f5, the band is drawn by four modules:

- `cells.ts` (857 lines): each cell's drawing and width (`CELLS`).
- `agent_row.ts` (389 lines): an agent row's state, cells and label, and
  the tree's shape.
- `band_tree.ts` (815 lines): the tree's nodes, folds, workspace links.
- `band.ts` (957 lines): the four rows, the account line, the document
  decoders, `treeInput`.

The seams cross:

- `band_tree.ts` builds an agent's row twice, from `agentLabel`,
  `agentCells` and `spendOn`: `agentNodes`' `agentRow` (`:683`) for the
  live tree and `stampedNodes`' `row` (`:779`) for the receipt's. Every
  agent has a row of its own, so no row sums several agents.
- `band.ts`'s `treeInput` (`:583`) decides the tree's phases
  (`mainPhase`, `turnPhase`) that SM9 moves into the thread mode.
- `band_tree.ts`'s `lifecycleOf` (`:585`) reads an agent's lifecycle
  (SM1, `agent_lifecycle.ts`) for `forestOf` and `stampedSplit`: agent
  state read in the tree.

## Target

- `agent_row.ts` builds every agent row, the live tree's and the
  receipt's (`agentRow(task)`, the receipt's with 🏁 for ⚫).
- `band_tree.ts` holds the tree only: shape, folds, the lines, links.
- `band.ts` holds the four rows and the document decoders (RF3).

Moves and one extraction; output unchanged.

## Checks

`band_tree.test.ts`, `rows.test.ts`, the row and tree cases unchanged.
