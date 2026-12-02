---
title: Receipts for a subagent's run and a typed /compact
state: implemented
kind: end-state
implemented-by:
  [
    nhooey/agentree-statusline#168,
    nhooey/agentree-statusline#169,
    nhooey/agentree-statusline#175,
    nhooey/agentree-statusline#176,
    nhooey/agentree-statusline#180,
  ]
---

# Receipts for a subagent's run and a typed /compact

Its steps are `AR1` … `AR5` in [The build order](#the-build-order), all done.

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

| What finished      | Drawn                                                                                                                                                           | Keyed by                                                                               |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| A subagent         | under its notification's `UserMessage`: `origin` `task-notification`, `task.id`                                                                                 | the `agentId`                                                                          |
| A typed `/compact` | on the next turn's receipt, after the turn's own rows, before its tag: its closing line (`TurnDuration`), or under its answer where it has none (`underAnswer`) | the session id (`receiptCompactsKey`), in the order filed, by the boundary's timestamp |

Claude Code draws a `/compact`'s own `UserMessage` row only as it is typed, twice within about 40 ms, and never again, not on a resize either.
Its boundary lands about 10 seconds later, and its `⎿ Compacted` line passes through no `ui.render` component.
So no place nearer the `/compact` is drawn once its figures are known, and its row goes on the receipt stamped at the end of the next turn, whose closing line Claude Code draws then.
A `/compact` after a session's last turn stays filed under the session id, which a restart, a `--resume` or a `--continue` keep, so the first receipt after one within 31 days draws it, and with none it is drawn nowhere.
`/clear` and `--fork-session` start a new session id, so a `/compact` before either is drawn nowhere.
Only a `/compact` the plugin heard is filed: one whose boundary a refresh finds after the load's first whole read of the session's transcript, while `rows.compact.transcript` is true.
A `/compact` already in the transcript at that read, or whose boundary lands with the option off, is never filed, so turning the option on files none of them.
A receipt stamped with the option off draws none of those filed, and owes them no more.

The row adds nothing to the receipt's other figures: 🎤 bills the turn alone, since the fold keeps a typed `/compact` as a compaction turn of its own and 🎤 bills the last turn that is no compaction, and 🎮, and 🧵 where it is stamped, count that compaction turn once, as they count every turn.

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
- **A `/compact`'s:** on a refresh, for each `/compact (manual)` turn the fold shows (`fileCompacts` in `register.tsx`), once per `/compact` the plugin heard: the load's first read of the session's transcript to its end marks every `/compact` already in it done, and a refresh with `rows.compact.transcript` false marks done every one it finds, so neither is filed then or later.
  A refresh whose transcript is not its session id's, as across a `/resume`, files nothing.
  A `/compact` raises no `turn.complete` of its own, and its boundary lands some seconds after it is typed.
  The refresh reads the transcript's last 4 MiB for the boundary and the `/compact` record after it (`compactCommand`), then files the compaction's figures under `receiptCompactsKey`, after any filed before, by the boundary's timestamp.
  The key is kept out of the receipts' index, dropped when nothing is owed, and pruned by `pruneSessions` 31 days after it was last written, at a session start, with the keys no current version writes (`compacts` itself, and those under `compact:` and `compact-command:`).
  Every change to it, a filing, a receipt's taking or that pruning, goes through one chain (`compactsInTurn` in `edges.ts`), so none is lost, and an entry that is not a whole `/compact` is logged once and dropped.
  A write that fails is logged once and tried again each refresh for up to `receiptWaitMs` from its first failure, then logged and given up.
  A boundary whose record is not written yet is logged once and left for the next refresh, for up to `receiptWaitMs` from its stamp, then logged and given up.
  A boundary with an answer, a prompt or another boundary before any `/compact` record, or one past those 4 MiB, is logged and given up.
- **A `/compact`'s row:** on the next receipt stamped in the session (`stamp` in `register.tsx`), each `/compact` filed whose boundary came before the turn's prompt (`compactsTaken`) is laid out as its row (`compactRow`), at the band's width and inset as the turn's own rows are, and joined after them (`receiptJoined`), in the order filed, while `rows.compact.transcript` is true.
  The receipt then owes them no more, drawn or not; one typed after the turn's prompt stays for the receipt after, and a turn that stamps no receipt leaves them all for the next that does.
  The receipt's own key is the last that stamp keeps in the receipts' index, and the answer's the last that `underAnswer` keeps, so none pushes the key drawn out under a small `starts-kept`.
  The receipt counts as filed once its value is written, so a failure after that still lets the `/compact`s it took go.
  Where letting them go is what fails, the next receipt draws them again: the lesser evil beside a row drawn nowhere.

## Options

`rows.agent-run` and `rows.compact`, each with `transcript` only, both `true` by default, in `plugin/src/options_spec.ts`, the defaults file and `docs/options.md`; their `place` is always `footer` and their `live` always `never`.

## The build order

1. **`AR1`, the trial.** Done: the plugin logs, once per shape, what Claude Code raises when a subagent ends and when `/compact` runs, and a live run settled the draw sites and the event a `/compact` is filed on, as above.
   A subagent's end raises `turn.complete` with its `agentId`, `reason` `answer` and `durationMs`, about a second before its notification draws.
2. **`AR2`, a subagent's figures.** Done: `agentRunRow` in `plugin/src/receipt.ts`, from a run's records to its row, with the `agent_run` row cases from the subagent sessions' agent files.
3. **`AR3`, a subagent's receipt.** Done: filed on `turn.complete` with `agentId` (`fileAgentRun` in `register.tsx`); drawn under the notification; `rows.agent-run`; harness tests for an agent's notification, an agent continued with SendMessage, one woken by its own background work, a run not filed yet or never, and a continuation written before its run is read.
   Agent files are read one reading at a time (`agentReadings`), so a receipt's polls and a refresh never fold the same bytes twice, unless one runs past `readLimitMs`.
4. **`AR4`, the `/compact` receipt.** Done: filed on a refresh (`fileCompacts` in `register.tsx`); drawn on the next turn's receipt, after the turn's own rows (`stamp`, `receiptJoined`); `rows.compact`; harness tests for a typed `/compact` whose record lands after its boundary, drawn on the next turn's receipt, counted once and not on the turn after, two `/compact`s before one turn, one filed while a receipt is stamped and drawn once on the next, one filed while a receipt's take holds the chain, one whose filing runs on past `readLimitMs` filed once, a receipt whose index write fails letting its `/compact`s go, one that cannot let them go drawing them again on the next, one owed when a session ends drawn on the first receipt after it resumes, an owed entry that is not a whole `/compact`, the receipt kept under `starts-kept` 1, the keys of the receipts drawn under their own row pruned, a turn that stamps no receipt leaving them owed, a record not written within `receiptWaitMs`, one logged as waiting once over several refreshes, a filing that fails and is filed on the next refresh, one that keeps failing and is given up after `receiptWaitMs`, the option off and then on, the option turned off before the next turn, a `/compact` already in the transcript at load, one filed before the band has drawn, and an automatic compaction billed in its turn's receipt with none of its own.
5. **`AR5`, docs and the acceptance check, live.** Done: `docs/layout.md`'s receipt section draws both rows, in [A subagent's run](../../../docs/layout.md#a-subagents-run) and [A typed `/compact`](../../../docs/layout.md#a-typed-compact); in a session here, two agents each get their row under their notification, a `/compact` gets its row on the receipt of the turn after it, and turning each option off stamps none.
   The log names each `/compact` as it is filed, with its record's `uuid` (`compact receipt: the /compact at … filed for the next receipt, its record …`), and as a receipt draws it (`compact receipt: the /compact at … stamped on the receipt of …`), so the check holds the receipt it lands on against the turn after the `/compact`.
   It needs `AR3` and `AR4`.

## Files

`plugin/hooks/register.tsx` (filing and drawing), `plugin/hooks/edges.ts` (the chain every change to the owed `/compact`s goes through, and their pruning), `plugin/src/receipt.ts` (the rows, and a `/compact`'s record after its boundary), `plugin/hooks/transcripts.ts` (an agent's records by id, read one reading at a time), `plugin/src/claude_records.ts` (each agent record's stamp to the millisecond, and a command record's name), `plugin/src/options_spec.ts`, `plugin/defaults/config.yaml`, `plugin/plugin-tests/band.test.ts`, `docs/options.md`.
