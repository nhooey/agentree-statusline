---
title: The account's dollar credits on the band
state: approved
kind: end-state
---

# The account's dollar credits on the band

Approved to build.
Its steps are `CB1` … `CB6` in [The build order](#the-build-order), and every one is built.
It closes once [The acceptance check](#the-acceptance-check) passes, run live by the user.

## Why

An account can hold dollar credits apart from its plan windows, each with an original amount, what is left and an expiry: claude.ai's cloud session credit ("$4 of $250 left", expiring in a day) and the Claude Console's promotional API credit ("$199.99 of $200.00").
Today they are seen only on the two billing pages.
The band shows the plan windows; it should show these beside them, for every user of the plugin, with no secret of theirs held by the plugin and no tool such as SecretSpec required.

## Where each figure is

| Credit                    | Answered by                                                    | Fields                                                                                                 |
| ------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| claude.ai cloud session   | `claude.ai/api/organizations/{org}/usage`, the web sign-in     | a window with `limit_dollars`, `used_dollars`, `remaining_dollars`; its `resets_at` is the expiry      |
| Console promotional       | `platform.claude.com/api/organizations/{org}/prepaid/credits`, the Console sign-in | `promo_tranches[]`: `granted_amount_minor_units`, `remaining_amount_minor_units`, `expires_at`, `granted_at`, `name` |

Both endpoints are undocumented.
A public balance API was asked for (`anthropics/claude-code#47574`) and closed as not planned.

`claude.ai`'s `usage` answer has the shape of `api.anthropic.com/api/oauth/usage`, which the plugin already reads with the session's own credential (`$.session.authorize()`, spent through `$.http.fetch`, the secret held by the host).
`CB1` found:

- **The cloud session credit is in that answer:** the window `iguana_necktie`, `limit` 250, `used` 245.58, `remaining` 4.42, `resets_at` 2026-11-05T07:59Z, read with the session's credential in two sessions.
- **The answer has an `extra_usage` key** besides `seven_day`, `limits` and `spend`.
  `CB1` logged keys and dollar windows only, so its figures are `CB1b`'s to log.

`CB1b` found, logging at each turn's end:

- **Extra usage is off on this account by the user's choice:** `is_enabled` false, `user_disabled` true, `credits_ever_enabled` true, `spend_limit_reached` false.
  Its `monthly_limit`, `used_credits`, `utilization`, `currency`, `decimal_places`, `daily` and `weekly` are all null while it is off, so the 💸 figures are still unseen.
- **Local turns don't spend the cloud credit:** its `used` stayed at 245.58 across 2½ hours of this checkout's turns, with no line logged after the first.
  It is spent by cloud sessions alone.
- **The Console refuses that credential:** its organizations request answers 403.
  The Console's credits come from `credits.command` alone.

## The design

- **The reading:** a `credits[]` list beside `buckets[]`, each entry `id`, `kind`, `label`, `remaining`, `granted`, `spent`, `currency`, `expires_at`, `granted_at`, `applies_to`, as `docs/usage-sources.md` gives it.
  A window or tranche is taken by its fields, never by its codename; one missing a field is dropped, not guessed.
- **The cloud session credit:** from the OAuth `usage` answer the plugin already fetches, at its 5-minute pace, with no setup.
- **The Console credits:** from the `credits.command` option, any program printing the `credits[]` JSON, run at the same pace.
  The plugin needs nothing more; a user may wrap theirs in `secretspec run`.
- **Kept:** the plugin keeps the reading per signed-in account in one small file under its state directory, `~/.local/state/agentree-statusline/`, and each status document reads that file without fetching.
- **On the band:** each credit as its glyph, its balance and 🔜 with the time to its expiry, drawn when its `show` conditions say, as below.
- **On the rows:** the 🎤 turn, 🤖 agent, 🎮 session and subagent rows say which pool paid for their work and how much, as below.

## The credits

| Credit                     | Glyph | Drawn as          | With `original`       | Drawn by default       |
| -------------------------- | ----- | ----------------- | --------------------- | ---------------------- |
| Cloud session credit       | ⛅    | `⛅ $4.4 🔜 15h`  | `⛅ $4.4/250 🔜 15h`  | balance > $0           |
| Console promotional credit | 🎁    | `🎁 $200 🔜 9.6d` | `🎁 $200/200 🔜 9.6d` | balance > $0           |
| Console prepaid credit     | 💵    | `💵 $12.0`        | `💵 $12.0/50.0`       | balance ≤ $20, or expiry < 7 days |
| Extra usage                | 💸    | `💸 $38.0`        | `💸 $38.0/50.0`       | spent > $0             |
| Claude Code guest passes   | 🎫    | `🎫 2`            | `🎫 2/3`              | never                  |

- **The figure:** what is left, written by `moneyFmt`: one decimal under $100, whole dollars from $100, and thousands with a `k` from $999.50 (`$4.4`, `$45.7`, `$200`, `$1.2k`), at most four characters after the `$`.
  Extra usage's is what is left of the month's cap; the guest passes' a count.
- **🔜:** the time to the credit's expiry, where it has one; extra usage has none, so 💸 never draws one.
  A prepaid credit's 🔜 is drawn only while its figure is amber or red, whichever condition made it so.
- **No figure:** a credit whose source is unset or failing is not in the reading, and is not drawn.
- **Expired:** kept in the reading, never drawn.
- **Every glyph draws two columns,** with no variation selector.

## The configuration

`credits` is a record option beside `rows` (`plugin/src/options_spec.ts`): its fields merge layer by layer, `show` merges credit by credit, and each list of conditions is replaced whole, as a list is.
Every condition is one map of `field`, `op`, `value` and `unit`, the same four keys every time; `op` is one of `<`, `<=`, `=`, `!=`, `>=`, `>`, and every map names its unit.
A credit is drawn when any one condition in its `show` list holds, and an empty list never draws it.

| `field`   | `unit`                       | Means                                              |
| --------- | ---------------------------- | -------------------------------------------------- |
| `balance` | `usd` or `percent`           | what is left, in dollars or as a share of the original |
| `spent`   | `usd`                        | what it has paid for since its period began        |
| `expiry`  | `days`, `hours` or `minutes` | the time to its expiry                             |

The defaults file, `plugin/defaults/config.yaml`, holds:

```yaml
credits:
  # Where: "account" on the 💳 row, after the windows, or "none".
  place: account
  # Each credit is drawn when any one condition in its list holds;
  # an empty list never draws it.  op: "<", "<=", "=", "!=", ">=", ">".
  show:
    cloud:   [{field: balance, op: ">", value: 0, unit: usd}]
    promo:   [{field: balance, op: ">", value: 0, unit: usd}]
    prepaid: [{field: balance, op: "<=", value: 20, unit: usd},
              {field: expiry, op: "<", value: 7, unit: days}]
    extra:   [{field: spent, op: ">", value: 0, unit: usd}]
    passes:  []
  # The colours, by the same conditions, for every credit: red wins.
  amber: [{field: expiry, op: "<", value: 7, unit: days},
          {field: balance, op: "<", value: 20, unit: percent}]
  red:   [{field: expiry, op: "<", value: 1, unit: days},
          {field: balance, op: "=", value: 0, unit: usd}]
  # Each credit's original amount after its figure: $4.4/250.
  original: false
  # A program that prints the credits[] JSON, for the Console's credits.
  command: null
```

To draw a credit always, give it `{field: balance, op: ">=", value: 0, unit: usd}`, which every known figure meets.

## Spending on the rows

One pool pays for a session's work at a time, chosen by its credential and its plan windows:

| The session                                    | Pays                                       | 🎤 turn row                            |
| ---------------------------------------------- | ------------------------------------------ | -------------------------------------- |
| A plan login, its windows under 100%           | the plan                                   | `💰6.4       🧠-42k`, the column blank |
| A plan login, a window at 100%, extra usage on | 💸 extra usage                             | `💰6.4  💸2.1  🧠-42k`                 |
| An API key                                     | 🎁 the promotional credit, then 💵 prepaid | `💰6.4  🎁6.4  🧠-42k`                 |
| A Claude Code on the web session               | ⛅ the cloud credit                        | `💰6.4  ⛅6.4  🧠-42k`                 |

- **The column:** after 💰, the payer's glyph and dollars; blank while the plan pays, which 🔋 and 🪫 already show.
  A turn that crossed into another pool shows the part after the crossing; the 🎮 session row sums its turns' records billed to the pool paying now, the one figure the column has room for.
- **The payer:** `CLAUDE_CODE_REMOTE` set is a web session, ⛅; `ANTHROPIC_API_KEY` set, with Bedrock and Vertex off, is an API key, 🎁 while an unexpired promotional credit has a balance, else 💵; a plan login with its 5-hour or weekly window at 100% and an `extra` credit in the reading is 💸.
  Bedrock, Vertex and anything else pay none of these.
- **The crossing:** 💸, and 💵 after 🎁, are counted from the first reading that found them paying, the moment before which is unknown; every other pool has paid since the session began.
  The plugin keeps the spell, and the first reading of the paying credit for the measured fall, in `$.state` (`agentree-statusline`'s `spending`) for the session and in `$.store` under `spending:<session id>`, so a `/reload-plugins`, a restart or a `--resume` counts on from them rather than from the reload; until the reloaded plugin has read the credits, the kept spell stands.
  A session start drops the store's entries saved over 31 days ago, the longest billing month, past which a start is of a period already over.
- **The amount:** each record's share of 💰, the API-equivalent estimate, billed to the pool paying when it was made, so an agent's row bills its own records.
  The 🎮 session row takes the measured fall in the pool's balance instead, once two readings bracket the session.

## Decided (2026-11-04, by the user)

1. **The conditions** are `{field, op, value, unit}` maps with the math operators, over `balance`, `spent` and `expiry`, as "The configuration" has them.
2. **`credits.place`** defaults to `"account"`: the 💳 row, after 🪫.
3. **The cloud session credit's glyph** is ⛅, the one cloud drawn two columns wide in every terminal.
4. **The rows' column** follows 💰: the payer's glyph and dollars, blank while the plan pays.
5. **The rows' amounts** are each record's share of the 💰 estimate, billed to the payer; the 🎮 session row takes the measured fall in the balance once two readings bracket the session.

6. **The configuration's shape** is the nested `credits` table, read through a `record` option type whose fields may be lists of conditions, alone or by credit.
7. **Extra usage's figures** are read as dollars until they are seen with extra usage on.

## The build order

1. **`CB1`, the trial.** Once per process, at the plugin's start, it logs what the session's credential reaches: the OAuth `usage` answer's keys with a value and each window with a dollar limit, then the Console's organizations and each one's prepaid credits, as figures only, never a body.
   Nothing drawn changes.
   Its findings are above, and its code is out of the plugin.
2. **`CB1b`, the second trial.** It logs `extra_usage`'s figures and the cloud credit's `used` at each turn's end, as figures only: extra usage's cap, spend and reset, and whether a local session moves the cloud credit.
   Its findings are above, and its code is out of the plugin.
3. **`CB2`, the reading.** `credits[]` in `docs/usage-sources.md`'s format, its parser (`credits` in `plugin/src/sources.ts`), with cases.
4. **`CB3`, the sources.** The cloud credit and extra usage from the OAuth answer, asked every 5 minutes apart from the plan windows, and kept per signed-in account in a file each status document reads without asking (`creditsVia` in `plugin/hooks/usage.ts`).
5. **`CB4`, the conditions and the cells.** The conditions evaluated in `plugin/src/credits.ts` with shared cases (`tests/fixtures/sources/conditions.json`), the five glyphs in `plugin/src/spec.ts`, and each credit's cell.
6. **`CB4b`, the credits drawn.** `credits` in `plugin/src/options_spec.ts`, the defaults file and the configuration reader (`plugin/src/config.ts`), through a `record` type; the credits on the 💳 row; the Console credits from `credits.command`, merged into the kept credits.
   Its `place` is `"account"` or `"none"`; a row of their own, and a mark for a credit with no figure, are not built.
7. **`CB6`, the spending column.** Built.
   The payer of each record, the column on the 🎤, 🤖, 🎮 and subagent rows, and the session row's measured figure; its cases.
   The column, `cost.spend`, is first to drop on a narrow terminal, and the receipt's rows leave it blank.
8. **`CB5`, docs and the acceptance check.** Built.
   The credits as drawn in `docs/layout.md` (the 💳 row, hiding, colour, shedding), `docs/options.md` (`credits` and its defaults), `docs/usage-sources.md` (the sources and `credits.command`) and the README's legend.
   On a narrow terminal the 💳 row sheds the credits whole, every one at once, after 🎨, 🔀 and 📁 and before 📅 and 🕐 (`ACCOUNT_SHED` in `plugin/src/band.ts`), so the row under `account-place: row` never draws a credit in part; under `account-place: tail` Claude Code cuts the footer's plain text itself.
   The live check is [The acceptance check](#the-acceptance-check), the user's to run.

## The acceptance check

Run in a session on this checkout's build (`plugin-build`, then `claude --plugin-dir result-plugin`, or `/reload-plugins` in one already open), signed in to the account whose billing pages hold the credits.
Configuration edits go in `~/.config/agentree-statusline/config.yaml` and are picked up within 30 seconds; the credits are asked for every 5 minutes, so give a fresh load up to 5 minutes.

1. **⛅ matches claude.ai.** Open claude.ai's usage page, where the cloud session credit reads "$X of $250 left".
   The 💳 row under the footer line shows, after the windows, `⛅ $X 🔜 <time>`: `$X` with one decimal under $100 (`$4.4` for $4.42, `$45.7` for $45.67) and in whole dollars from $100 (`$245`), and 🔜 the time to the expiry the page gives.
2. **🎁 matches the Claude Console.** Set `credits: {command: <program>}` to a program of yours printing the Console's credits as `{"schema_version": 1, "credits": [{"id": …, "kind": "promo", "remaining": 199.99, "granted": 200, "expires_at": …}]}`.
   The 💳 row adds `🎁 $200 🔜 <days>d` after ⛅, its expiry the Console billing page's.
3. **The original amounts.** Add `original: true` under `credits`.
   The row reads `⛅ $X/250` and `🎁 $200/200`; take it out again.
4. **A `show` of `[]` draws none.** Set `credits: {show: {cloud: [], promo: []}}`.
   Both leave the 💳 row and the windows stay as they were; remove the setting and both return.
5. **`place: none` and `hide`.** `credits: {place: none}` takes every credit off the row; with it removed, `hide: [account.credits.promo]` takes 🎁 off alone and leaves ⛅.
6. **The colours.** Set `credits: {amber: [{field: balance, op: ">=", value: 0, unit: usd}], red: []}`.
   Both figures turn amber, the glyphs and 🔜 keeping the text's colour; remove it, and a credit expiring within a day, as ⛅ often is, is red again.
7. **The column after 💰 is blank.** On a plan login under 100% in both windows, the 🎤, 🧵 and 🎮 rows above the prompt have nothing between 💰 and 🧠.
8. **Narrow.** Under the shipped `rows`, the tree's root draws 📦 🌿 🔀, so the 💳 row's left holds 📁, and 🎨 with an output style other than the default.
   Narrow the terminal until the 💳 row is too wide: 🎨 and 📁 leave first, then ⛅ and 🎁 together, each whole, while 📅 and 🕐 stay.
   Narrower still, 📅, 🕐 and the windows' 🔜 leave in turn, and only then is the row cut with `…`; no width draws a credit in part, such as `⛅ $4…`.

## Files

- `plugin/hooks/usage.ts` and `plugin/src/sources.ts`: the fetch, the command and the reading.
- `plugin/hooks/edges.ts`: the credits the 💳 row draws, by the option.
- `plugin/src/credits.ts`: the conditions and each credit's cell.
- `plugin/src/cells.ts` and `plugin/src/band.ts`: the 💳 row's label, and how it sheds.
- `plugin/src/spending.ts`: the payer and the column after 💰.
- `plugin/src/options_spec.ts`, `plugin/src/config.ts` and `plugin/defaults/config.yaml`: the option, its reader and its defaults.
- `plugin/test/credits.test.ts`, `plugin/test/sources.test.ts`, `plugin/test/rows.test.ts` and `plugin/plugin-tests/band.test.ts`: the tests.
- `docs/usage-sources.md`, `docs/layout.md`, `docs/options.md` and `README.md`: the docs.
