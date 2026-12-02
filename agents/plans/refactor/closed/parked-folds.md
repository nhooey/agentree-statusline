---
title: SM1b A parked agent keeps its fold and its clock
state: implemented
kind: implementation
part-of: refactor
needs: [agent-status]
touches: [plugin/test/band_tree.test.ts]
implemented-by: [b2ce6a5, bf5e892]
cost: 1M tokens, $1, 0.1% of the weekly limit
---

# SM1b A parked agent keeps its fold and its clock

SM1's `lifecycle` (`agent_lifecycle.ts`) gives the agent row its `live`
and `ended`, and every reader of an agent's ⌛ or fold agrees with them.
A `completed` agent is parked, `live` and not `ended`, while its ETA has
time left, an agent under it is at work or a background task it started
is open.

- **The clock** is the agent row's own: `agentCells` (`agent_row.ts`)
  runs ⌛ on to now while `lifecycle`'s `live` holds. Every agent the
  tree holds has a row of its own, and no row sums several agents' ⌛.
- **The fold kept**: `pruneFolds` keeps the fold of every agent the tree
  draws (`drawnAgents`, over the placement `forestOf` shares with the
  drawing, through `lifecycleOf`), and an agent that is not `ended` is
  drawn, so a parked agent's ⊞ stays folded.

## Checks

- `band_tree.test.ts`, "a fold goes once the tree no longer draws its
  row", keeps the fold of an agent parked on a background shell or on
  ETA time left, and drops the fold of one whose ETA has run out past
  finished-within.
- No fixture or golden changes.
