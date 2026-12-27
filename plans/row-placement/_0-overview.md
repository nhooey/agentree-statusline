---
state: in-progress
needs:
  - row-placement
---

# Row placement: each row where it reads best

Control per-row placement (`above` vs `footer`) and account-row layout consistently across live and receipt views.

## Desired state

- `rows.<row>.place` (`above` or `footer`) and `account-place` control row placement cleanly across live and receipt views.

### Check

- Live acceptance check `RP8` in `row-placement.md` passes.

## Scope boundaries

- **Non-Goals:** altering credit calculations or configuration file precedence.
