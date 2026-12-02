---
title: Receipts for a subagent's run and a typed /compact
state: approved
kind: end-state
---

# Receipts for a subagent's run and a typed /compact

Approved to build.
Its steps are `AR1` … `AR5` in [The build order](#the-build-order): `AR1` to `AR4` are done, and so is `AR5`'s docs part; `AR5`'s live acceptance check is open.

## Why

The plugin stamps one receipt per turn of the main thread, on the turn's closing line.
A subagent that finishes gets none: its cost reaches the transcript only as part of the 🤖 row of the turn that ran it, and a background agent that finishes after that turn is in no receipt until the next one.
A typed `/compact` gets none either: it opens no turn of the main thread, and its dollars and tokens are only in 🎮.
An automatic compaction stays as it is, billed in the receipt of the turn it landed in.

## What each receipt is

**A subagent's.** One row on the receipt's grid, at `hint-inset`, dim as the receipt's rows are:

- **Label:** the kind glyph its `.meta.json` type gives, 🏁, and the agent's name, its description, else its type, else its id, as the band's stamped tree draws an agent that ended.
- **Cells:** 🎤's, from the agent's own records: 💰 its dollars, 🧩 its tokens, 🎯 its cache rate, ⌛ how long it ran (`turn.complete`'s `durationMs`), its 🤖/🔧 split, its diff lines, and its 🪫 shares of the plan windows.
- **Figures:** the agent's records summed from its own file, the one whose `agent-<id>.jsonl` names the finished `agentId`, priced per record at its own model, as the panel prices them.

**A typed `/compact`'s.** One row the same way, at the turn scope (`compactRow`):

- **Label:** 🤏, 🏁 and the compaction's own label, the fold's compaction turn's text, `/compact (manual)`.
- **Cells:** what the stamped receipt's 🎮 counts for the compaction, from the boundary's own `compactMetadata`, which no later record adds to, and the last summary's estimate, its characters at `SUMMARY_CPT` a token, as the fold estimates it: 💰 `preTokens` at the cache-read rate and the summary's tokens at the output rate, marked `~`, an estimate, as 🧵 marks its 💰 once it holds a compaction; 🧩 ▴ `preTokens` weighted as a cache read and ▾ the summary's tokens; and ⌛ from `durationMs`.

## Where each is drawn

| What finished      | Drawn under                                                                                                   | Keyed by                                                       |
| ------------------ | ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| A subagent         | its notification's `UserMessage`: `origin` `task-notification`, `task.id`                                     | the `agentId`                                                  |
| A typed `/compact` | its `UserMessage`: `origin` `unclassified`, text `/compact` with or without what it keeps, by its `requestId` | the boundary's timestamp, reached from its own record's `uuid` |

A `/compact`'s row carries no time and no duration, so it is matched by its `requestId`, the message id it is drawn as, which is the `uuid` of the `/compact`'s own record, `<command-name>/compact`.
Claude Code writes that record just after the boundary, its summary and a caveat, stamped when the `/compact` was typed.
Its receipt is filed under `compactKey` (the session and the boundary's timestamp), and `compactCommandKey` (the session and the record's `uuid`) leads to that key.
A row whose `requestId` leads to no receipt draws nothing: a `/compact` still running, one never filed, or an automatic compaction, which has no `/compact` row and is billed in its turn's receipt.
Only a `/compact` the plugin heard is filed: one whose boundary a refresh finds after the load's first whole read of the session's transcript, while `rows.compact.transcript` is true.
A `/compact` already in the transcript at that read, or whose boundary lands with the option off, is never filed, so turning the option on files none of them, and its row draws nothing.

Claude Code launches every Agent call in the background: its `ToolResult` has `status` `async_launched` and an `agentId` whether or not the call asks for the background, so every subagent ends in a task notification and none in a `ToolResult` of its own.
A `/compact` draws no `CommandOutput`.

An agent continued with SendMessage, or woken by its own background work, finishes again under the same `agentId`; each run is filed under the `agentId` by its `turnId`, with when it ended and how long it ran, and drawn under the notification of that run.
A notification's `task.durationMs` counts from when its task began: the spawn, or the SendMessage that woke the agent last, since a wake by the agent's own background work goes on with the same task.
So run i is the notification's where some run j, i itself or one before it, began `task.durationMs` before run i ended, within `agentRunMatchMs`; of the runs that fit, the nearest, unless another fits within `agentRunApartMs` as near.
A notification no run fits, two fit as well, or with no duration draws nothing.
A run never filed (the option off, or before the plugin heard it) can still draw another run's receipt: where one filed run alone lines up with its notification within `agentRunMatchMs`, that run is drawn.
A notification whose `task.type` names a kind other than `local_agent` draws nothing; a subagent's and a shell's leave it out, and a shell's id has no runs.

A run bills the records of the agent's file stamped while it ran, to the millisecond: from `durationMs` before its `turn.complete` less `agentRunLeadMs`, but not before the run filed before it ended, to that end and `agentRunLagMs` more.
A continuation written before a run is read bills nothing into it.
A run the plugin never heard is no bound: the next run's lead reaches back past its start, as far as the run filed before, and may bill that run's last records.

## When each is filed

- **A subagent's:** on `turn.complete` with `agentId`, the run is filed at once with no lines, once per run, under `agentRunsKey` (the session and the `agentId`) by its `turnId`, so a notification of a run that is not filed yet, or never is, draws nothing rather than another run's receipt.
  Its lines are filed once its records' input tokens add up to `turn.complete`'s `usage`, polled as the main receipt polls, for up to `receiptWaitMs`; a run with no `usage` gets none, and an agent with no file is given up after `agentFileReads` reads.
  Each change to the filed runs bumps their own atom, `agentRuns`, which only the notifications read.
- **A `/compact`'s:** on a refresh, for each `/compact (manual)` turn the fold shows with no receipt filed (`fileCompacts` in `register.tsx`), once per `/compact` the plugin heard: the load's first read of the session's transcript to its end marks every `/compact` already in it done, and a refresh with `rows.compact.transcript` false marks done every one it finds, so neither is filed then or later.
  A refresh whose transcript is not its session id's, as across a `/resume`, files nothing.
  A `/compact` raises no `turn.complete` of its own, and its boundary lands some seconds after its `UserMessage` draws.
  None is laid out before the band has drawn and given its width; it waits for the refresh after.
  The refresh reads the transcript's last 4 MiB for the boundary and the `/compact` record after it (`compactCommand`), then files the record's `uuid` under `compactCommandKey` and after it the receipt under `compactKey`, and only then marks it done.
  So a filing cut short between the two leaves no receipt and is filed whole on the next refresh of the same load; a reload between them leaves it with none for good, since the new load's first read marks it done.
  A write that fails is logged once and tried again each refresh for up to `receiptWaitMs` from its first failure, then logged and given up.
  A boundary whose record is not written yet is logged once and left for the next refresh, for up to `receiptWaitMs` from its stamp, then logged and given up.
  A boundary with an answer, a prompt or another boundary before any `/compact` record, or one past those 4 MiB, is logged and given up.
  Each filing bumps its own atom, `compacts`, which only the `/compact` rows read.

## Options

`rows.agent-run` and `rows.compact`, each with `transcript` only, both `true` by default, in `plugin/src/options_spec.ts`, the defaults file and `docs/options.md`; their `place` is always `footer` and their `live` always `never`.

## The build order

1. **`AR1`, the trial.** Done: the plugin logs, once per shape, what Claude Code raises when a subagent ends and when `/compact` runs, and a live run settled the draw sites and the event a `/compact` is filed on, as above.
   A subagent's end raises `turn.complete` with its `agentId`, `reason` `answer` and `durationMs`, about a second before its notification draws.
2. **`AR2`, a subagent's figures.** Done: `agentRunRow` in `plugin/src/receipt.ts`, from a run's records to its row, with the `agent_run` row cases from the subagent sessions' agent files.
3. **`AR3`, a subagent's receipt.** Done: filed on `turn.complete` with `agentId` (`fileAgentRun` in `register.tsx`); drawn under the notification; `rows.agent-run`; harness tests for an agent's notification, an agent continued with SendMessage, one woken by its own background work, a run not filed yet or never, and a continuation written before its run is read.
   Agent files are read one reading at a time (`agentReadings`), so a receipt's polls and a refresh never fold the same bytes twice, unless one runs past `readLimitMs`.
4. **`AR4`, the `/compact` receipt.** Done: filed on a refresh (`fileCompacts` in `register.tsx`); drawn under the `/compact` row its `requestId` leads from; `rows.compact`; harness tests for a typed `/compact` whose record lands after its boundary, two `/compact`s each under its own row, a record not written within `receiptWaitMs`, one logged as waiting once over several refreshes, a receipt write that fails and is filed whole on the next refresh, one that keeps failing and is given up after `receiptWaitMs`, the option off and then on, a `/compact` already in the transcript at load, one filed only once the band has drawn, and an automatic compaction billed in its turn's receipt with none of its own.
5. **`AR5`, docs and the acceptance check, live.** The docs are done: `docs/layout.md`'s receipt section draws both rows, in [A subagent's run](../../../docs/layout.md#a-subagents-run) and [A typed `/compact`](../../../docs/layout.md#a-typed-compact).
   The live check is open: in a session here, two agents and a `/compact` each get their row where the table says, and turning each option off stamps none.
   The log names, once per outcome of each `/compact` row, its `requestId` and the `/compact` it leads to or none (`compact receipt: row "<requestId>" is the record of …`), held against the `uuid` of the `/compact`'s record in the transcript, so the check shows the `requestId` is that `uuid`.
   It needs `AR3` and `AR4`.

## Files

`plugin/hooks/register.tsx` (filing and drawing), `plugin/src/receipt.ts` (the rows, and a `/compact`'s record after its boundary), `plugin/hooks/transcripts.ts` (an agent's records by id, read one reading at a time), `plugin/src/claude_records.ts` (each agent record's stamp to the millisecond, and a command record's name), `plugin/types/index.d.ts` (the `compacts` atom), `plugin/src/options_spec.ts`, `plugin/defaults/config.yaml`, `plugin/plugin-tests/band.test.ts`, `docs/options.md`.
