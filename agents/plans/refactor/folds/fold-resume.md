---
state: proposed
observed-commit: e40aa03
touches:
  - plugin/hooks/transcripts.ts
  - plugin/hooks/inbox.ts
  - plugin/hooks/fold_io.ts
---

# SM5 A fold read on from its save, one reader and one saver

## Observed state

Three folds (main transcript in `transcripts.ts`, agent files in `transcripts.ts`, and inboxes in `inbox.ts`) follow the same load/resume/read/save lifecycle independently.
The whole-line piece-reading loop (read up to the last newline, doubling chunk size on a long line) is implemented three times, and the throttled two-slot saver (`(seq + 1) % 2`, throttled by `CONFIG.foldSaveMs`, logged on failure) is implemented twice.

## Desired state

- `plugin/hooks/fold_io.ts` provides `readWholeLines($, path, from, size, fold)` shared by all three folds and `slotSaver(dir, slots)` holding `{ seq, dirty, savedAt }` shared by the agent and inbox folds.
- Main transcript keeps its head-and-parts save format while using the same throttle.
- File names, slot order, and saved contents are unchanged, existing fold and reload tests pass unchanged, and a table test covers `readWholeLines` over an in-memory reader (empty, single line, line longer than piece, trailing partial line).

## Transition

1. Create `plugin/hooks/fold_io.ts` with `readWholeLines` and `slotSaver`.
2. Migrate main transcript, agent file, and inbox folds in `transcripts.ts` and `inbox.ts` to use `fold_io.ts`.
3. Add the `readWholeLines` table test and verify `tests` and `typecheck` pass.
