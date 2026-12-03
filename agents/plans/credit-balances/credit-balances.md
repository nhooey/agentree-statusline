---
state: in-progress
observed-commit: e40aa03
touches:
  - plugin/hooks/usage.ts
  - plugin/hooks/edges.ts
  - plugin/src/sources.ts
  - plugin/src/credits.ts
  - plugin/src/cells.ts
  - plugin/src/band.ts
  - plugin/src/spending.ts
  - plugin/src/options_spec.ts
  - plugin/src/config.ts
  - plugin/defaults/config.yaml
  - docs/usage-sources.md
  - docs/layout.md
  - docs/options.md
  - README.md
---

# The account's dollar credits on the band

## Observed state

Implementation steps `CB1` through `CB6` (including `CB1b`, `CB4b`, and `CB5`) are built and merged on `master`.
The plugin reads cloud session credits and extra usage from the OAuth `usage` response and Console credits from `credits.command`, evaluates `{field, op, value, unit}` show/amber/red conditions in `plugin/src/credits.ts`, draws credits on the `💳` row with whole-group narrow shedding (`ACCOUNT_SHED`), and renders the spending payer column after `💰`.
Extra usage (`is_enabled: false` on the test account) has not been observed live with non-null figures yet, so its values are read as dollars until observed.
The plan remains open until the live acceptance check passes.

## Desired state

- The `💳` row displays account dollar credits beside plan windows: `⛅` (cloud session credit), `🎁` (Console promotional credit), `💵` (Console prepaid credit), `💸` (extra usage), and `🎫` (guest passes), each two columns wide with `moneyFmt` formatting and `🔜` expiry when applicable.
- `credits` configuration in `plugin/defaults/config.yaml` supports `place` (`account` or `none`), per-credit `show` condition lists, `amber` and `red` colour conditions, `original` toggle, and `command` for Console credits.
- The spending column after `💰` on `🎤`, `🤖`, `🎮`, and subagent rows shows the active non-plan payer (`💸`, `🎁`, `💵`, or `⛅`) and stays blank while the plan pays.
- On narrow terminals, `💳` sheds all credits together whole after `🎨`, `🔀`, and `📁` and before `📅` and `🕐`, never truncating a credit mid-cell.
- Every live acceptance check passes in a real Claude Code session.

## Transition

Run the live acceptance check in a session on a local build (`plugin-build`, then `claude --plugin-dir result-plugin` or `/reload-plugins`) signed in to an account holding credits:

1. Confirm `⛅ $X 🔜 <time>` on the `💳` row matches the cloud session credit and expiry on claude.ai's usage page.
2. Configure `credits: {command: <program>}` returning `credits[]` JSON and confirm `🎁 $200 🔜 <days>d` appears after `⛅`.
3. Set `credits: {original: true}` and confirm `⛅ $X/250` and `🎁 $200/200` render, then remove the setting.
4. Set `credits: {show: {cloud: [], promo: []}}` and confirm both disappear while plan windows stay, then remove the setting.
5. Confirm `credits: {place: none}` hides all credits and `hide: [account.credits.promo]` hides `🎁` alone.
6. Set `credits: {amber: [{field: balance, op: ">=", value: 0, unit: usd}], red: []}` and confirm both figures turn amber while glyphs and `🔜` keep text colour, then remove the setting.
7. Confirm the column between `💰` and `🧠` is blank on a plan login under 100% in both windows.
8. Narrow the terminal and confirm `🎨` and `📁` shed first, then `⛅` and `🎁` together whole while `📅` and `🕐` stay, and no width draws a partial credit.
