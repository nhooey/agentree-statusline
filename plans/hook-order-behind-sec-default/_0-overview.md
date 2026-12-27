---
state: approved
needs:
  - hook-order-behind-sec-default
---

# agentree-statusline sees every session and subagent start behind cc-plugin-sec-default

Ensure `agentree-statusline` initializes sessions and subagents reliably even when `cc-plugin-sec-default` runs earlier in the hook chain.

## Desired state

- Every session start, `/reload-plugins`, and subagent start delivers `agentree-statusline`'s setup without skipped-hook notices regardless of plugin load order.

### Check

- Live verification in `hook-order-behind-sec-default.md` passes under managed settings.

## Scope boundaries

- **Non-Goals:** modifying `cc-plugin-sec-default` or upstream Claude Code hook dispatch.
