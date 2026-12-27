---
state: in-progress
needs:
  - config-merge
---

# Configuration: one set of options, merged from files and flags

Unify configuration loading across the Python port and TypeScript plugin with layered YAML defaults and CLI overrides.

## Desired state

- Both the Python package and the plugin read one merged set of options across built-in defaults, user-global YAML, project YAML, project-local YAML, and CLI flags.

### Check

- Live acceptance checks in `config-merge.md` pass.

## Scope boundaries

- **Non-Goals:** redesigning row rendering or credit-balance thresholds.
