---
state: in-progress
observed-commit: e40aa03
touches:
  - spec/options.yaml
  - plugin/defaults/config.yaml
  - tools/gen-spec.py
  - coding_agent_usage_line/options.py
  - coding_agent_usage_line/config.py
  - plugin/src/config.ts
  - plugin/hooks/edges.ts
  - docs/options.md
---

# Configuration: one set of options, merged from files and flags

## Observed state

Implementation steps 1 through 7 are built and merged on `master`.
`spec/options.yaml` and `plugin/defaults/config.yaml` govern both the Python port and the plugin, with `tools/gen-spec.py --check` keeping generated code and `docs/options.md` tables in sync.
Both ports walk up from the session root to `.git` (falling back to the main checkout's local file in a worktree), parse YAML with the core schema, merge scalars by precedence, replace lists, and merge table fields per field.
Live acceptance steps 2, 3, and 7 have passed; steps 4 through 6 remain to be verified live by the user.

## Desired state

- Both the Python package and the plugin read one merged set of options from built-in defaults (`plugin/defaults/config.yaml`), user-global YAML (`$XDG_CONFIG_HOME/agentree-statusline/config.yaml` or `~/.config/agentree-statusline/config.yaml`), project YAML (`<root>/.config/agentree-statusline/config.yaml`), project-local YAML (`<root>/.config/agentree-statusline/config.local.yaml`), and (for Python) command-line flags.
- `rows` configures each row's `live` (`never`, `running`, `always`) and `transcript` boolean independently, merging per field across layers.
- Unknown keys or invalid YAML skip the file with a warning (stderr in Python, log and one transcript line per file mtime in the plugin); invalid values skip only that key or list.
- Changing a config file or moving the session root via `/cd` takes effect on the next 30-second tick without `/reload-plugins`.
- All live acceptance checks pass in a real session.

## Transition

Verify the remaining live acceptance checks (steps 4–6) with `.config/agentree-statusline/config.local.yaml` setting `rows` for `turn`, `agent`, and `session` to `{live: always, transcript: true}`:

1. End a turn in a session started in this repository and confirm the plugin keeps all three rows (`🎤`, `🤖`, `🎮`) live and stamps all three in the receipt.
2. End a turn in a session started in another repository (or `/tmp`) and confirm the plugin keeps `🤖` and `🎮`, drops `🎤`, and stamps `🎤` alone.
3. Run `/cd` from this repository to the other repository and confirm the next tick picks up the other project's layer so the following turn stamps `🎤` alone.
