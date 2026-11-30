---
title: SM5 A fold read on from its save, one reader and one saver
state: proposed
kind: implementation
part-of: refactor
touches: [plugin/hooks/transcripts.ts, plugin/hooks/inbox.ts, plugin/hooks/fold_io.ts]
cost: 4M tokens, $4, 0.4% of the weekly limit
---

# SM5 A fold read on from its save, one reader and one saver

## Now

Three folds (main transcript, agent files, inboxes) go through the same
life, each written out apart:

```mermaid
stateDiagram-v2
  [*] --> loading
  loading --> resumed: newest slot within the file and its digest matches
  loading --> fresh: no slot matches (or the file shrank)
  resumed --> reading
  fresh --> reading
  reading --> reading: next piece (a line longer than a piece doubles it)
  reading --> current: at the file's end
  current --> saved: dirty, and foldSaveMs since the last save
  saved --> reading: the file grows
  current --> fresh: the file shrinks
```

Each module keeps one record per file it folds, with that file's save
state in the record:

- **Main:** `transcripts.ts`'s `folded` map holds a `Folded` per
  transcript: its fold, `offset`, the save's `mark`, `savedAt` and
  `savedTo`.
- **Agent:** `transcripts.ts`'s `agentFilesKept` holds an `AgentFile` per
  agent transcript, settled to each listing of the folder; its
  `transcript` is an `AgentKept` with the fold, `seq` and `savedAt`.
- **Inbox:** `inbox.ts`'s `kept` holds a session's `Kept`, a
  `FileRecord` per file (`unchecked` off the save, or `current` at a
  stamp with its rest) beside the session's one save state, `seq`,
  `dirty` and `savedAt`.

Lines are `inbox.ts`'s on `master` and `transcripts.ts`'s at 3ebab84
(nhooey/agentree-statusline#160):

| Step | Main (`transcripts.ts`) | Agent (`transcripts.ts`) | Inbox (`inbox.ts`) |
| --- | --- | --- | --- |
| record | `Folded` `:249` | `AgentFile` `:58`, `AgentKept` `:66` | `FileRecord` `:34`, `Kept` `:42` |
| load | `loadFold` `:276` | `savedFold` `:583` | `loadKept` `:116` |
| piece loop | `foldOf` `:203`–`:218` | `foldAgentPieces` `:558` | `readOn` `:162`–`:178` |
| throttled save | `saveMainFold` `:316` | `saveFold` `:606` | `save` `:195` |

The piece loop (read up to the last newline, double on a line longer than
a piece) is written three times; the two-slot save (`(seq + 1) % 2`,
throttled by `CONFIG.foldSaveMs`, logged on failure) twice, agent and
inbox.

## Target

- `hooks/fold_io.ts`: `readWholeLines($, path, from, size, fold)`, the
  one piece loop the three folds share; `slotSaver(dir, slots)`, the one
  throttled two-slot writer the agent and inbox folds share, with
  `{ seq, dirty, savedAt }` as its state, held in each module's record.
- Main keeps its head-and-parts save, through the same throttle.
- The file names, slot order and contents are unchanged.

## Tests

`fold-saves.json`, `inbox_fold.test.ts`, `inbox_records.test.ts`,
`agent_fold.test.ts`, `agent_files.test.ts` and the `band.test.ts`
reload cases pass unchanged. New: a piece-loop table
(empty, one line, a line longer than a piece, a trailing partial line)
over an in-memory reader.
