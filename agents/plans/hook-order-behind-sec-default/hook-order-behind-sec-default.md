---
state: approved
observed-commit: e40aa03
touches:
  - plugin/hooks/register.tsx
  - plugin/src/eta_instructed.ts
---

# agentree-statusline sees every session and subagent start behind cc-plugin-sec-default

## Observed state

`cc-plugin-sec-default` runs before `agentree-statusline` and answers `classic.SessionStart` and `classic.SubagentStart` without calling `next`, causing Claude Code to skip `agentree-statusline`'s hooks and emit a skipped-hook notice.
Upstream issue [anthropics/claude-code#104236](https://github.com/anthropics/claude-code/issues/104236) tracks this behaviour.
`agentree-statusline` avoids hooking `classic.SessionStart` and `classic.SubagentStart`, delivering the ETA instruction via `prompt.submit` (once per main conversation, checked against the transcript) and `agent.spawn` (appended to each subagent's prompt).
Whether `cc-plugin-sec-default` passes `agent.spawn` through to the user tier under managed settings has not yet been confirmed live.

## Desired state

- Every session start, `/reload-plugins`, and subagent start delivers `agentree-statusline`'s setup and draws its rows regardless of plugin load order.
- Neither `/reload-plugins` nor a subagent start produces a skipped-hook notice.
- Which `cc-plugin-sec-default` hooks return without calling `next` is verified from source or live managed-settings debug output.

## Transition

1. Inspect `cc-plugin-sec-default`'s hook handlers (or run a live session under managed settings with `claude --debug`) to confirm `agent.spawn` is not bypassed and the subagent receives the ETA instruction.
2. Verify `/reload-plugins` and a subagent start each draw their rows with no skipped-hook notice.
3. If `cc-plugin-sec-default` also consumes `agent.spawn`, switch subagent ETA delivery to an unconsumed event or wait for the upstream fix in `anthropics/claude-code#104236`.
