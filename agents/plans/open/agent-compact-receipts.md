---
title: Receipts for a subagent's run and a typed /compact
state: approved
kind: end-state
---

# Receipts for a subagent's run and a typed /compact

Approved to build. Its steps are `AR1` … `AR5` in
[The build order](#the-build-order): `AR1` to `AR3` are done, and `AR4` and
`AR5` are open.

## Why

The plugin stamps one receipt per turn of the main thread, on the turn's
closing line. A subagent that finishes gets none: its cost reaches the
transcript only as part of the 🤖 row of the turn that ran it, and a
background agent that finishes after that turn is in no receipt until the
next one. A typed `/compact` gets none either: it opens no turn of the
main thread, and its dollars and tokens are only in 🎮. An automatic
compaction stays as it is, billed in the receipt of the turn it landed in.

## What each receipt is

**A subagent's.** One row on the receipt's grid, at `hint-inset`, dim as
the receipt's rows are:

- **Label:** the kind glyph its `.meta.json` type gives, 🏁, and the
  agent's name, its description, else its type, else its id, as the
  band's stamped tree draws an agent that ended.
- **Cells:** 🎤's, from the agent's own records: 💰 its dollars, 🧩 its
  tokens, 🎯 its cache rate, ⌛ how long it ran (`turn.complete`'s
  `durationMs`), its 🤖/🔧 split, its diff lines, and its 🪫 shares of
  the plan windows.
- **Figures:** the agent's records summed from its own file, the one
  whose `agent-<id>.jsonl` names the finished `agentId`, priced per
  record at its own model, as the panel prices them.

**A typed `/compact`'s.** One row the same way, labelled with the
compaction's own label, its cells from the fold's compaction turn,
`/compact (manual)`: 💰 and 🧩 from `preTokens` at the cache-read rate,
marked an estimate as 🎮 marks one, and ⌛ from `durationMs`.

## Where each is drawn

| What finished      | Drawn under                                                               | Keyed by                 |
| ------------------ | ------------------------------------------------------------------------- | ------------------------ |
| A subagent         | its notification's `UserMessage`: `origin` `task-notification`, `task.id` | the `agentId`            |
| A typed `/compact` | its `UserMessage`: `origin` `unclassified`, text `/compact`               | the boundary's timestamp |

Claude Code launches every Agent call in the background: its `ToolResult`
has `status` `async_launched` and an `agentId` whether or not the call asks
for the background, so every subagent ends in a task notification and none
in a `ToolResult` of its own. A `/compact` draws no `CommandOutput`.

An agent continued with SendMessage, or woken by its own background work,
finishes again under the same `agentId`; each run is filed under the
`agentId` by its `turnId`, with when it ended and how long it ran, and
drawn under the notification of that run. A notification's
`task.durationMs` counts from when its task began: the spawn, or the
SendMessage that woke the agent last, since a wake by the agent's own
background work goes on with the same task. So run i is the
notification's where some run j, i itself or one before it, began
`task.durationMs` before run i ended, within `agentRunMatchMs`; of the
runs that fit, the nearest, unless another fits within `agentRunApartMs`
as near. A notification no run fits, two fit as well, or with no
duration draws nothing, so a run never filed (the option off, or before
the plugin heard it) draws no other run's receipt. A notification whose
`task.type` names a kind other than `local_agent` draws nothing; a
subagent's and a shell's leave it out, and a shell's id has no runs.

A run bills the records of the agent's file stamped while it ran, to the
millisecond: from `durationMs` before its `turn.complete` less
`agentRunLeadMs`, but not before the run filed before it ended, to that
end and `agentRunLagMs` more. A continuation written before a run is
read bills nothing into it. A run the plugin never heard is no bound: the
next run's lead reaches back past its start, as far as the run filed
before, and may bill that run's last records.

## When each is filed

- **A subagent's:** on `turn.complete` with `agentId`, the run is filed
  at once with no lines, once per run, under `agentRunsKey` (the session
  and the `agentId`) by its `turnId`, so a notification of a run that is
  not filed yet, or never is, draws nothing rather than another run's
  receipt. Its lines are filed once its records' input tokens add up to
  `turn.complete`'s `usage`, polled as the main receipt polls, for up to
  `receiptWaitMs`; a run with no `usage` gets none, and an agent with no
  file is given up after `agentFileReads` reads. Each change to the filed
  runs bumps their own atom, `agentRuns`, which only the notifications
  read.
- **A `/compact`'s:** once the fold shows a new `/compact (manual)` turn,
  on the next refresh after its `compact_boundary` is written. A
  `/compact` raises no `turn.complete` of its own, and its boundary lands
  some seconds after its `UserMessage` draws.

## Options

`rows.agent-run` and `rows.compact`, each with `transcript` only, both
`true` by default, in `plugin/src/options_spec.ts`, the defaults file and
`docs/options.md`; their `place` is always `footer` and their `live`
always `never`.

## The build order

1. **`AR1`, the trial.** Done: the plugin logs, once per shape, what Claude
   Code raises when a subagent ends and when `/compact` runs, and a live
   run settled the draw sites and the event a `/compact` is filed on, as
   above. A subagent's end raises `turn.complete` with its `agentId`,
   `reason` `answer` and `durationMs`, about a second before its
   notification draws.
2. **`AR2`, a subagent's figures.** Done: `agentRunRow` in
   `plugin/src/receipt.ts`, from a run's records to its row, with the
   `agent_run` row cases from the subagent sessions' agent files.
3. **`AR3`, a subagent's receipt.** Done: filed on `turn.complete` with
   `agentId` (`fileAgentRun` in `register.tsx`); drawn under the
   notification; `rows.agent-run`; harness tests for an agent's
   notification, an agent continued with SendMessage, one woken by its
   own background work, a run not filed yet or never, and a continuation
   written before its run is read. Agent files are read one reading at a
   time (`agentReadings`), so a receipt's polls and a refresh never fold
   the same bytes twice, unless one runs past `readLimitMs`.
4. **`AR4`, the `/compact` receipt.** Filed and drawn as above, with a
   harness test. It needs only `AR1`, but starts after `AR3` lands, since
   both change how `register.tsx` files and draws a receipt.
5. **`AR5`, docs and the acceptance check, live.** `docs/layout.md`'s
   receipt section; then in a session here: two agents and a `/compact`
   each get their row where the table
   says, and turning each option off stamps none. It needs `AR3` and
   `AR4`.

## Files

`plugin/hooks/register.tsx` (filing and drawing), `plugin/src/receipt.ts` (the
rows), `plugin/hooks/transcripts.ts` (an agent's records by id, read one
reading at a time), `plugin/src/claude_records.ts` (each agent record's
stamp to the millisecond),
`plugin/src/options_spec.ts`, `plugin/defaults/config.yaml`,
`plugin/plugin-tests/band.test.ts`, `docs/options.md`.
