---
state: in-progress
observed-commit: e40aa03
touches:
  - spec/options.yaml
  - plugin/defaults/config.yaml
  - tools/gen-spec.py
  - coding_agent_usage_line/options.py
  - plugin/src/config.ts
  - plugin/hooks/register.tsx
  - plugin/src/band.ts
  - plugin/src/receipt.ts
  - plugin/src/cells.ts
  - plugin/tools/draw-figures.ts
  - plugin/plugin-tests/band.test.ts
  - tests/fixtures/gen/config.py
  - docs/layout.md
  - docs/options.md
  - plugin/README.md
---

# Row placement: each row where it reads best

## Observed state

Implementation steps `RP1` through `RP7` are built and merged on `master`.
`rows.<row>.place` (`above` or `footer`, fixed to `footer` for `tag`) replaces `live-place`, `right-edge` derives `5` whenever any live row is `above` (else `2`), `LABEL_MIN` is `12`, prompt/reply text and row press handlers are removed, and `account-place` defaults to `row` with `📦 🌿 📁 🔀 🎨` on the left and `💳` windows plus `📅 🕐` on the right.
Step `RP8`, the live acceptance check in a real session, remains to be completed by the user.

## Desired state

- Each row is placed independently via `rows.<row>.place`: by default `🎤` (`turn`) and `🎮` (`session`) draw above the prompt, while `💳` (`account`) and `🤖` (`agent`) draw under the footer line above Claude Code's agent panel.
- All rows above the prompt, under the footer line, in the receipt, and in the agent panel share one column grid (`right-edge: 5` when any live row is `above`, left indent `hint-inset: 2`).
- `🎤`, `🤖`, and `🎮` labels show their marks alone (plus `📨` on `🤖`), flush right against the first column, with no press handlers.
- The `💳` row draws workspace info (`📦 🌿 📁 🔀 🎨`) on the left and account windows plus `📅 🕐` on the right, shedding by rank (`🎨`, `🔀`, `📁`, `📅`, `🕐`, then window `🔜`) on narrow terminals.
- `🎤` and `🎮` yield to `AbovePrompt` surveys (`hasSurvey`) and collapse cleanly with Claude Code's `[-]`.
- All live acceptance checks in `RP8` pass.

## Transition

Run the live acceptance check (`RP8`) in a session started in this repository:

1. Run `coding-agent-usage-line.py --show-config` and confirm `rows` and derived `right-edge: 5` appear with no warnings, matching the plugin log.
2. Verify during a turn that `🎤` and `🎮` draw above the prompt (with `[-]` on `🎤`), `💳` and `🤖` draw under the footer line (or according to the user's `rows` overrides), and neither `🎤` nor `🤖` shows prompt or reply text.
3. Verify `🎮`, `🤖`, and agent panel rows align on the same columns and start at the same left column.
4. Verify `💳` shows `💳 🪫 🔜`, `📦 🌿 📁` (plus `🔀` and `🎨` when applicable), and `📅 🕐`, shedding `🎨` and `🔀` first at 100 columns.
5. End the turn and confirm the receipt stamps as the closing line above the band while kept rows remain live.
6. Open a question picker (`AskUserQuestion`) and confirm above-prompt rows yield while it is open and return afterward.
7. Toggle `[-]` and confirm above-prompt rows collapse and reopen.
8. Override `rows: {agent: {transcript: true}, session: {transcript: true}}` in `.config/agentree-statusline/config.local.yaml` and confirm the next receipt includes `🤖` and `🎮` within one tick without `/reload-plugins`.
