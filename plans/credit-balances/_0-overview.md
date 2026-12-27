---
state: in-progress
needs:
  - credit-balances
---

# The account's dollar credits on the band

Display cloud session credits, extra usage, and Console credits on the `💳` row with configurable alert thresholds.

## Desired state

- Cloud session credits, extra usage, and Console credits render on the `💳` row with configured show/amber/red thresholds and narrow shedding.

### Check

- Live acceptance check in `credit-balances.md` passes.

## Scope boundaries

- **Non-Goals:** modifying non-credit usage windows or config file layering.
