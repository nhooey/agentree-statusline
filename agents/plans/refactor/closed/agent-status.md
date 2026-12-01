---
title: SM1 A subagent's status, one lifecycle off one function
state: implemented
kind: implementation
part-of: refactor
touches: [plugin/src/agent_lifecycle.ts, plugin/src/agent_row.ts, plugin/src/band_tree.ts, plugin/src/band.ts, plugin/src/cells.ts, plugin/src/subagent_tasks.ts, plugin/test/agent_lifecycle.test.ts]
implemented-by: nhooey/agentree-statusline#161
cost: 5M tokens, $5, 0.5% of the weekly limit
---

# SM1 A subagent's status, one lifecycle off one function

## The readers, measured on `master` at 1ac59bc

`$.agent.list()` gives an `AgentStatus` string. `taskStatus`
(`subagent_tasks.ts:142`) maps `idle` to `completed`, and an agent the
list has let go is `completed` too (`subagent_tasks.ts:173`, `:222`). From
there `task.status` travels as a `string` inside `TreeTask.task: Dict`,
and each reader decides for itself whether the agent is live:

| Where (`master`) | Asks | Answer |
| --- | --- | --- |
| `band_tree.ts` (`forestOf`, for `drawnAgents` and `pruneFolds`) | fold kept? | drawn: not `ended`, ended under linger, or over a drawn agent |
| `band_tree.ts:457` (`ended`) | ended? | `failed`, `killed`, or `completed` and not parked |
| `band_tree.ts:751` (`groupNode`) | clock still running? | `running` or `waiting` |
| `claude_subagent_render.ts:699` (`agentCells`) | clock still running? | `running` or parked |
| `claude_subagent_render.ts:417` (`parked`) | paused? | `waiting`, or `completed` with ETA left, agents under it or background |
| `claude_subagent_render.ts:216` (`agentState`) | phase and mode marks | its own ladder, `pending` → queued |
| `claude_subagent_render.ts:438` (`runningParents`) | still to finish? | `running` or `pending` |
| `claude_subagent_render.ts:317` (`backgroundCount`) | background stopped? | `failed`, `killed` |
| `subagent_tasks.ts:175` (`inboxTargets`) | inbox counted? | not `killed`, `failed` |
| `agent_message.ts:61` (`LIVE`) | live sender? | `pending`, `running`, `waiting`, `idle` (raw, before the map) |
| `claude_render.ts:357` (`etaReading`) | clock stops at end? | `killed`, `failed` |

Eleven places, five different answers to "is it live". `TASK_ENDED`
(`claude_records.ts:783`) has `stopped` in it too, but that is a
background task's TaskOutput, another machine.

```mermaid
stateDiagram-v2
  [*] --> queued: pending
  queued --> running
  running --> parked: waiting, or completed with ETA left / agents under it / background
  running --> ended: completed (nothing pending), failed, killed
  parked --> running: resumed
  parked --> ended: ETA runs out, last child ends, background ends
  ended --> [*]: linger seconds after, unless a live child hangs under it
```

## Problems

- **A parked agent's group clock stops.** `groupNode`'s `live` is
  `running || waiting`, `agentCells`' is `running || parked`: a
  `completed` agent parked on an ETA is live on its own row and ended in
  its group's ⌛. Kept as is here; listed under SM1b.
- `status` is untyped: a typo is a new state, drawn in amber
  (`phaseSpan`).

## Target

`plugin/src/agent_lifecycle.ts` holds the vocabulary and the model:

- `type TaskStatus = { kind: KnownStatus } | { kind: "unknown"; text }`,
  `KnownStatus` being `pending`, `running`, `waiting`, `completed`,
  `failed` and `killed`. An unknown status carries its text, "" for a
  missing or false one, and is drawn as its first two characters in
  amber.
- `parseStatus(v)` reads a task's `status` field into it, once per
  reader. `taskStatus` (`subagent_tasks.ts`) maps `idle`, and an agent
  the list has let go, to `completed` before that.
- `type Lifecycle = { phase; mode; live; ended; end }` and
  `lifecycle(status, usage, waitingOn, now): Lifecycle`, one switch over
  the status ending in a `never` check: the phase and mode marks, whether
  the clock runs on to `now` (`live`), whether the agent has ended, and
  its last record (`end`, `last_seen` else `last_epoch`).
- A `completed` agent is parked, `live` and not `ended`, while an agent
  under it is at work, a background task it started is open, or its ETA
  has time left. A `pending` or unknown agent is neither `live` nor
  `ended`.
- `holdsParent(status)` (running or pending) and `stopped(status)`
  (failed or killed) answer the two questions that read the status alone.

Its readers:

| Reader | Reads |
| --- | --- |
| `agent_row.ts` `agentCells`, `agentLabel` | `lifecycle`: marks, `live`, `end` |
| `band_tree.ts` `lifecycleOf` (`forestOf`, `stampedSplit`) | `lifecycle`: `ended`, `end` |
| `agent_row.ts` `runningParents` | `holdsParent` |
| `agent_row.ts` `backgroundCount`, `subagent_tasks.ts` `inboxTargets` | `stopped` |
| `cells.ts` `etaReading` (the clock stops at `end`) | `stopped`, passed as a boolean |

`agentStart(fold)` in `subagent_tasks.ts` is the one start of an agent's
transcript, for `inboxTargets` and `taskOf` alike.

`agent_message.ts`'s `LIVE` set is a separate model: it reads the raw
`AgentStatus`, `idle` included, before `taskStatus` maps it.

## Tests

`plugin/test/agent_lifecycle.test.ts` keeps the replaced readers as an
oracle and runs them against `lifecycle`, `holdsParent` and `stopped`
over 20,000 random statuses (unknown, "", `idle` and non-strings
included), usages, waits and clocks: the phase, mode, `live`, `ended`,
parent and stopped answers agree everywhere, and a pending or unknown
agent is neither live nor ended. The goldens and the row and tree cases
are unchanged.
