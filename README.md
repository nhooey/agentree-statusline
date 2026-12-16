# agentree-statusline

[![tests](https://github.com/nhooey/agentree-statusline/actions/workflows/tests.yml/badge.svg)](https://github.com/nhooey/agentree-statusline/actions/workflows/tests.yml)

Your Claude Code session and its subagents as a live tree above the prompt, with cost, plan usage and timing.

It is a plugin for [Claude Code](https://claude.com/claude-code).
Its rows share one grid, so every figure stays on the same screen column on every row, and you can switch tabs and compare sessions at a glance.

## Above the prompt and under the footer line

Drawn by the `agentree-statusline` plugin in [`plugins/agentree-statusline/`](plugins/agentree-statusline/README.md), one scope a row.
Above the prompt, the session's threads as a tree: 🎮 the session at its root, then 🧵 the main thread with, under it, 🎤 its turn while it runs and the subagents it started, and under each thread the background shells (💻) and Monitors (📡) it has open; under Claude Code's own footer line, the 💳 account, just over the agent panel, whose rows Claude Code draws itself.
Here the two places are drawn together, the prompt between them left out:

```
  ⊟ 🎮        📦repo 🌿golden-clean        💰  35                 🧩 ▴2.7M ▾841k  🎯98٪  ⌛9.3h         🤖⠶⠄ 🔧⠆⠀ 🚦⠄⠀  🔋 3.8٪   🪫 8.45٪
  ╰⊟ 🧵    🟢 main  Che…  🧬O⁵🐇  🤖   3m  💰  35   🧠 115k  11٪  🧩 ▴2.7M ▾841k  🎯98٪  ⌛9.3h         🤖⠆⠀ 🔧⠄⠀ 🚦⠶⠄  🔋 3.8٪   🪫 8.45٪
     ├─ 🎤 🟢 turn  Why…  🧬O⁵🐇  🛫 200   💰 6.4   🧠 -42k  -4٪  🧩 ▴525k ▾151k  🎯98٪  ⌛  8m         🤖⠶⠆ 🔧⠆⠀ 🚦⠀⠀  🔋 1.2٪   🪫 1.56٪
     ├─ 🎩 🟢 Clover      🧬O⁵🐇  🤖  13m  💰 0.0   🧠  32k  16٪  🧩 ▴7.1k ▾400   🎯93٪  ⌛ 15m         🤖⠶⠶ 🔧⠀⠀ 🚦⠀⠀  🔋  .01٪  🪫  .011٪
     ├─ 🔍 🟢 Marigold …  🧬O⁵🐇  🔧  11m  💰 0.1   🧠  32k  16٪  🧩 ▴ 14k ▾800   🎯93٪  ⌛ 12m ⛳ +50s 🤖⠄⠀ 🔧⠶⠦ 🚦⠀⠀  🔋  .02٪  🪫  .022٪  💾 +  9  -  4
     ├─ 🤖 🟢 Willow      🧬H⁴    🤖 8.3m  💰 0.0   🧠  10    0٪  🧩 ▴ 10  ▾ 10   🎯 0٪  ⌛ 10m         🤖⠶⠶ 🔧⠀⠀ 🚦⠀⠀  🔋  .00٪  🪫  .000٪
     ├─ 🔩 🟢 Bluebell    🧬So🐌  🤖 333   💰 0.1   🧠  60k  30٪  🧩 ▴ 13k ▾1.3k  🎯97٪  ⌛6.7m         🤖⠶⠦ 🔧⠄⠀ 🚦⠀⠀  🔋  .01٪  🪫  .016٪
     ├─ 📐 🟢 Thistle     🧬O⁵🐇  🚦 4.7m  💰 0.0   🧠  32k  16٪  🧩 ▴7.1k ▾400   🎯93٪  ⌛  5m         🤖⠄⠀ 🔧⠀⠀ 🚦⠶⠦  🔋  .01٪  🪫  .011٪
     ├─ 🐚 🟢 sleep 300 && make test                                                     ⌛  2m
     ╰─ 🤖 🟡 Quince      🧬O⁵🐇  🥚  30s
  -- INSERT -- ⏵⏵ auto mode on (shift+tab to cycle)
  📁~/src/statusline-fixture/deep/tree                                                    💳 🔜 6.7m 🔋  15٪  🔜 1.9d 🪫  87٪    📅 2026-08-16  🕐 02:23:20
```

Read these three first:

* **🎮 💰 35**: the session has cost $35 at API prices.
* **💳 🔜 6.7m 🔋 15٪**: the account has used 15٪ of its 5-hour window, which resets in 6.7 minutes.
  🪫 is the same for the weekly window, and 🦊, where the account has one, for the weekly Fable window; each 🔜 leads the windows that reset then, the soonest first.
* **🧵 🧠115k 11٪**: the main thread's context holds 115k tokens, 11٪ of the window.

| Row | Label | Scope | Place |
|---|---|---|---|
| 🎮 | the mark, then the session's name in its colour (once /rename names it) in the names' column, 📦 🌿 🔀 | the main thread and every agent | above the prompt, the tree's root |
| 🧵 | the mark, its state, 📨 with the messages waiting for its next turn, `main` and the first line of its latest text | the main thread alone | above the prompt, under 🎮 |
| subagents | each one's head, name and the first line of its latest text | each subagent alone | above the prompt, under the thread that started it; between turns, those running or paused |
| 🎤 | the mark, its state and the prompt typed last | the turn | above the prompt, under 🧵, first, while a turn runs |
| 💳 | 📁 Directory · 🎨 Style · 💳 Account · 🔋 🪫 🦊 Windows · 🔜 Resets · ⛅ 🎁 💵 💸 🎫 [Credits](docs/layout.md#the-rows) · 📅 Date · 🕐 Clock | the account and where the session works | under the footer line |

Each row's place is `rows` in the [configuration files](docs/options.md#configuration-files); see [Layout](docs/layout.md#the-rows).

Every row's figures, left to right: 🧬 Model · 🛫 Rate or Doing · 💰 Cost · ⛅ 🎁 💵 💸 [Credit paying](docs/layout.md#column-by-column) · 🧠 Context · 🧩 Tokens · 🎯 Hits · ⌛ Elapsed · ⛳ ETA · 🤖 Thinking · 🔧 Tools · 🚦 Waiting · 🔋 5-hour · 🪫 Weekly · 💾 Diff.

## Prompt receipt

Stamped by the plugin as each turn ends, in place of Claude Code's `✻ Worked for …` line, and kept in the transcript: the 🎤 row as it stood when the turn ended, dim, then the turn's tag.
🧵 and 🎮 stay live on screen, and `rows` can stamp them too.
A turn that ran subagents stamps the band's tree instead: 🧵, under it 🎤 and then every agent the turn ran that had finished, 🏁, each under the agent that started it; one still at work is stamped on the first receipt after it ends ([Layout](docs/layout.md#the-receipt)).

```
  🎤 🏁 turn  And this one?                💰 0.2   🧠 +21k +10٪  🧩 ▴ 18k ▾3.5k  🎯97٪  ⌛  3m         🤖⠶⠄ 🔧⠦⠀ 🚦⠀⠀  🔋  .03٪  🪫  .043٪

🔺🔖 8f37748e #12  💳 🔋  41٪  🪫  63٪  📅 2026-08-16  🕐 02:23:20
```

The prompt that opened the turn carries the same tag under it, 🔻🔖, with the account's limits as the turn started, so the two lines side by side show what the turn took from each plan window.

## Install

The readouts are a Claude Code plugin, which needs only Claude Code: there is nothing to install beyond a clone.

```sh
git clone https://github.com/nhooey/agentree-statusline.git ~/src/agentree-statusline
```

The rows above the prompt and under the footer line, and the receipt, are the plugin's.
Install it from the clone, which Claude Code then reads in place:

```sh
cd ~/src/agentree-statusline
claude plugin marketplace add "$PWD"
claude plugin install agentree-statusline@agentree-statusline
```

Its settings, such as the usage source and what it hides, are in the [configuration files](docs/options.md#configuration-files); [`plugins/agentree-statusline/README.md`](plugins/agentree-statusline/README.md) has the rest.

Every setting's default is in one YAML file, [`plugins/agentree-statusline/defaults/config.yaml`](plugins/agentree-statusline/defaults/config.yaml), which the plugin reads at every load.
To change a setting, write only that key in your own file; every key it leaves out keeps the default, and follows the defaults file as it changes:

```sh
mkdir -p ~/.config/agentree-statusline
echo 'mark-spacing: false' > ~/.config/agentree-statusline/config.yaml
```

A project's settings go in its own `.config/agentree-statusline/` instead; see [Configuration files](docs/options.md#configuration-files).

For ⛳ ETAs, the `agentree-statusline` plugin gives each session and subagent the ETA instruction, the short form in [`plugins/agentree-statusline/hooks/eta-instruction.md`](plugins/agentree-statusline/hooks/eta-instruction.md).
A session gets it as its first prompt's context, and again after a compaction or `/clear`; a subagent gets it at the end of the prompt it is spawned with.
Neither route relies on the `SessionStart` or `SubagentStart` hooks, whose events Claude Code's built-in cc-plugin-sec-default sends on past the plugin on a machine with managed settings, and each conversation gets one copy.
Link the skill as well, which holds the full rules and what `recurse` asks for; where the plugin is not enabled, also tell agents to use the skill:

```sh
ln -s ~/src/agentree-statusline/skills/coding-agent-usage-line-report-eta ~/.claude/skills/
echo 'For any task you expect to take more than about a minute, as the main agent or as a subagent, follow the `coding-agent-usage-line-report-eta` skill.' >> ~/.claude/CLAUDE.md
```

## Legend

The legend has one table per topic.
Each glyph has a name, and a ✓ marks each readout that draws it: the plugin's rows, above the prompt and under the footer line, the subagent rows and the receipt.
Where a glyph means something different on one readout, the table says so.

### Rows

| Glyph | Name | Meaning | Rows | Subagent | Receipt |
|---|---|---|:-:|:-:|:-:|
| 💳 | Account | the plan's own figures for the whole account, on every device, and where the session works; under the footer line | ✓ | | |
| 🎤 | Turn | the turn; above the prompt while it runs | ✓ | | ✓ |
| 🧵 | Main thread | the main thread alone; in the band's tree under 🎮; on the receipt when `rows` stamps it, or over the subagents the turn ran | ✓ | | ✓ |
| 🎮 | Session | the main thread and every agent; the root of the band's tree above the prompt; on the receipt when `rows` stamps it | ✓ | | ✓ |
| ⊟ ⊞ | Fold | in the band's tree, a row with children, opened or folded; folding hides its subtree, and every other row is drawn | ✓ | | |

### Chat and project

| Glyph | Name | Meaning | Rows | Subagent | Receipt |
|---|---|---|:-:|:-:|:-:|
| 🎨 | Style | output style, when not the default, on 💳 | ✓ | | |
| 🔀 | PR | pull request number, on 💳 | ✓ | | |
| 📨 | Queue | messages sent to the agent and not yet delivered, Claude Code's "N queued"; on the 🧵 row, messages waiting for the main thread's next turn | ✓ | ✓ | |
| 📦 | Project | the project, on 💳; in a worktree, the main repository | ✓ | | |
| 📁 | Directory | current directory, on 💳, the project's root drawn as 📦 | ✓ | | |
| 🌿 | Branch | branch, clean tree, on 💳; on a subagent row, the branch of a worktree the agent works in apart from the session's | ✓ | ✓ | |
| 🍂 ✱ | Dirty | branch, uncommitted changes, on 💳 | ✓ | | |
| 💾 | Diff | lines added and removed; blank where none were | ✓ | ✓ | ✓ |
| 📅 | Date | today's date; on the receipt, when it was stamped | ✓ | | ✓ |
| 🕐 | Clock | the time; on the receipt, when it was stamped | ✓ | | ✓ |

### Model

| Glyph | Name | Meaning | Rows | Subagent | Receipt |
|---|---|---|:-:|:-:|:-:|
| 🧬 `O⁵` | Model | family initial and major version, such as `O⁵` Opus 5, `S⁵` Sonnet 5 or `H⁴` Haiku 4.5; on the rows, the turn's | ✓ | ✓ | |
| 🐌 | Low | reasoning effort `low` | ✓ | ✓ | |
| 🐢 | Medium | reasoning effort `medium` | ✓ | ✓ | |
| 🐇 | High | reasoning effort `high` | ✓ | ✓ | |
| 🏃 | Xhigh | reasoning effort `xhigh` | ✓ | ✓ | |
| 🚀 | Max | reasoning effort `max` | ✓ | ✓ | |

### Cost and tokens

| Glyph | Name | Meaning | Rows | Subagent | Receipt |
|---|---|---|:-:|:-:|:-:|
| 💰 | Cost | cost in dollars, at API prices | ✓ | ✓ | ✓ |
| `~` | Estimate | a figure partly estimated: 💰 with a compaction in it, 🧠 read from one | ✓ | | ✓ |
| 🧩 | Tokens | tokens in and out | ✓ | ✓ | ✓ |
| ▴ | Input | billable-equivalent input tokens | ✓ | ✓ | ✓ |
| ▾ | Output | output tokens | ✓ | ✓ | ✓ |
| 🛫 | Rate | the main thread's tokens per second, on the 🎤 row; on a subagent row, a shell's | ✓ | ✓ | |
| 🔧 🚦 🤖 … | Doing | in 🛫's column, what the thread is doing and for how long: 🔧 a tool, 🚦 waiting on you or an agent, 🤖 the model, which shows the token rate until it has written nothing for a minute (amber from ten). On a subagent row, with the paused and ended marks too | ✓ | ✓ | |
| 🎯 | Hits | prompt-cache hit rate | ✓ | ✓ | ✓ |

### Context

| Glyph | Name | Meaning | Rows | Subagent | Receipt |
|---|---|---|:-:|:-:|:-:|
| 🧠 | Context | context size and share of the window; on the 🎤 row, how much the turn grew it | ✓ | ✓ | ✓ |
| 🤏 | Compactions | how often the agent's window has been compacted | | ✓ | |

### Time

| Glyph | Name | Meaning | Rows | Subagent | Receipt |
|---|---|---|:-:|:-:|:-:|
| ⌛ | Elapsed | how long the row's scope has run; on a subagent row, the agent's age | ✓ | ✓ | ✓ |
| ⛳ | ETA | time the answer or agent says it has left; on the receipt, the turn's last report | ✓ | ✓ | ✓ |
| 🤖 | Thinking | time with the model | ✓ | ✓ | ✓ |
| 🔧 | Tools | time inside tools | ✓ | ✓ | ✓ |
| 🚦 | Waiting | time waiting on you, or on agents it started | ✓ | ✓ | ✓ |
| ⠄ ⠆ ⠦ ⠶ | Gauge | that figure's share of the three | ✓ | ✓ | ✓ |

* **🤖 🔧 🚦 are gauges** with eight dots between the three, so `🤖⠶⠄ 🔧⠆⠀ 🚦⠄⠀` means five eighths thinking, two in tools and one waiting.
  On the main thread's row and a subagent's they share out ⌛.
  The 🎤 and 🎮 rows sum agent-seconds, which can outrun the wall clock, so there they are proportions of themselves.
* **Each row counts its own thread.**
  A parent waiting on the agents it started reads that time as 🚦.
  So do `AskUserQuestion`, `ExitPlanMode` and `Agent` calls.
* **⛳ comes from a skill.**
  Agents report their time left through the [`coding-agent-usage-line-report-eta`](skills/coding-agent-usage-line-report-eta/SKILL.md) skill (see [ETA](docs/layout.md#eta)).
  ⛳ is blank until a report arrives and after the answer finishes.
  A parent's ETA is never earlier than that of any agent it still has running.

### Plan windows

| Glyph | Name | Meaning | Rows | Subagent | Receipt |
|---|---|---|:-:|:-:|:-:|
| 🔋 | 5-hour | share of the 5-hour window | ✓ | ✓ | ✓ |
| 🪫 | Weekly | share of the weekly window | ✓ | ✓ | ✓ |
| 🦊 | Fable | share of the weekly Fable window, where the account has one, on the 💳 row | ✓ | | |
| 🎼 🎭 🍳 🔌 🤝 | Weekly windows | share of the weekly Opus, Sonnet, Omelette, OAuth-apps and Cowork windows, each where the account has one and `weekly-windows` turns it on (all off by default), on the 💳 row | ✓ | | |
| 🔜 | Reset | time until the window resets, on the 💳 row | ✓ | | |
| 💯 | Full | a full 100٪ | ✓ | ✓ | ✓ |
| `?` | Unknown | a share that cannot be derived yet | ✓ | ✓ | ✓ |

* **The 💳 row's shares are the plan's own figure.**
  They come from Claude Code or another [usage source](docs/usage-sources.md).
* **Every other row's are estimates.**
  The program prices the row's requests and divides by a dollars-per-percent rate calibrated from this machine's history.
  See [Accounting](docs/accounting.md).

### Credits

| Glyph | Name | Meaning | Rows | Subagent | Receipt |
|---|---|---|:-:|:-:|:-:|
| ⛅ | Cloud | the cloud session credit Claude Code on the web spends: on the 💳 row, what is left and 🔜 its expiry; after 💰, what a web session has paid from it | ✓ | ✓ | |
| 🎁 | Promotional | a Claude Console promotional credit, from `credits.command`: on the 💳 row, what is left and 🔜 its expiry; after 💰, what an API key has paid from it | ✓ | ✓ | |
| 💵 | Prepaid | the Claude Console prepaid balance, from `credits.command`: on the 💳 row once it is down to $20 or expires within 7 days; after 💰, what an API key has paid from it once the promotional credits are spent | ✓ | ✓ | |
| 💸 | Extra usage | extra usage, while it is on: on the 💳 row once it has spent something this month, what is left of the month's cap; after 💰, what it has paid once a plan window is at 100٪ | ✓ | ✓ | |
| 🎫 | Guest passes | Claude Code guest passes, from `credits.command`: on the 💳 row only where `credits.show` asks for them | ✓ | | |

* **On the 💳 row they are the account's own balances,** read every 5 minutes; [Options](docs/options.md#the-credits) says which are drawn and when they turn amber or red.
* **After 💰 is the one paying now,** blank while the plan pays; see [Column by column](docs/layout.md#column-by-column).

### Background tasks

| Glyph | Name | Meaning | Rows | Subagent | Receipt |
|---|---|---|:-:|:-:|:-:|
| 💻 | Shells | background shells it started and has not heard the end of | | ✓ | |
| 📡 | Monitors | Monitors it started and has not heard the end of | | ✓ | |

Both are drawn while the agent runs and while it is paused, and not once it has failed or been killed.
Paused, the state mark after 🟡 still says which one it waits on; the count says how many.

In the band's tree each open shell and Monitor is also a row of its own, under the thread that started it (🧵 main or the agent), after its agents, laid out as an agent's row: 💻 or 📡, the call's description (else its command, short), the last line of its output where an agent's latest message stands, and ⌛ how long it has run.
It leaves a while after the thread hears its end ([The tree](docs/layout.md#the-tree)).

| Glyph | Name | Meaning |
|---|---|---|
| 📂 | Folder | before a shell's or Monitor's name, the folder its command's leading `cd` changes to, where that is not its thread's own |
| 🔴 | Failed | a shell or Monitor that ended with a non-zero exit code |
The counts then stand only on a folded row, whose shells' rows are hidden.

### Agent kind

These glyphs open a subagent row.
Each is named for the agent type it stands for; `other` covers every other type, custom agents included.

| Glyph | Name | Glyph | Name |
|---|---|---|---|
| 🔩 | general-purpose | 🍴 | fork |
| 🎩 | claude | 🔗 | workflow |
| 🔍 | Explore | 🐚 | shell |
| 📐 | Plan | 🌐 | remote |
| 📚 | claude-code-guide | 🎎 | teammate |
| 📟 | statusline-setup | 🤖 | other |

### Agent state

A subagent row's phase follows its kind; what the agent is doing within it fills the 🛫 column, with how long it has been doing it.

| Glyph | Name | Meaning |
|---|---|---|
| 🟢 | Running | the agent is working |
| 🟡 | Paused | it ended its turn, but work it started is still going |
| ⚫ | Not running | an agent that has ended, or the main thread between turns; the mark after it says how an agent ended |
| 🏁 | Finished | on the receipt, a thread that had ended when the turn's end stamped it |

| Phase | Glyph | Name | Meaning |
|---|---|---|---|
| 🟢 | 🤖 | Thinking | the model has the floor |
| 🟢 | 🔧 | Tool | a tool call is waiting on its result |
| 🟢 | 🚦 | Waiting | on a question to you, or on an agent it started |
| 🟡 | 💤 | Agents | an agent under it is still running or not started |
| 🟡 | 💻 | Shell | a background shell it has not heard the end of |
| 🟡 | 📡 | Monitor | a Monitor it has not heard the end of |
| 🟡 | 📋 | Held | Claude Code holds it waiting on nothing it can name, such as its plan's approval |
| 🟡 | ⛳ | ETA | nothing it can name, but a live ETA in its last message |
| 🟡 | 🥚 | Pending | not started |
| ⚫ | ✅ | Completed | finished, and waiting on nothing |
| ⚫ | ❌ | Failed | ended with an error |
| ⚫ | 🛑 | Killed | stopped |
| ⚫ 🟡 | 💥 | API error | its last answer died on an API error once Claude Code's retries ran out; paused or ended as it otherwise would be |

Claude Code calls an agent completed both when it has finished and when it has ended its turn to wait.
The row reads the agent's transcript and its children to tell the two apart; in the plugin, Claude Code's agent list says `waiting` for the second, and the row is paused whatever the transcript holds.

### Subagent rows

| Glyph | Name | Meaning |
|---|---|---|
| 👶🏻 | Children | how many agents hang directly under it |

### Turn tags

| Glyph | Name | Meaning |
|---|---|---|
| 🔻🔖 | Start | under a prompt, the turn it opens: the first 8 characters of its `promptId`, then Claude Code's turn index, the account's 💳 🔋 and 🪫 as it started, and when it started |
| 🔺🔖 | End | under the receipt, the turn it bills, already answered, the account's 💳 🔋 and 🪫 as it was stamped, and when it was stamped |
| `› 📨` | Message | a message from another agent, folded: the sender's task in bold, then the message's first line, dim; where several agents share the sender's name, the one whose last reply holds that line |

## Three rules the display follows

* **Figures never move.**
  Every value has a fixed width and gets a unit instead of more digits, as in `1.2k`, `4.5M` or `1.5h`.
  A number stays in the same place from the first prompt to the thousandth.
* **Brightness shows the unit.**
  A figure with a unit is shaded by it, in its own hue: dim for a bare count or seconds and minutes, normal for `k` or hours, bright for `M` or days, so `841k` and `8.4M` read apart at a glance.
  A reset countdown runs the other way, bright inside the hour.
  Cost has no unit letter and stays dim under $1.
  Percentages already have a ceiling, so they follow separate rules.
* **Agents are counted.**
  On the 🎤 and 🎮 rows, the tokens, costs, plan shares and times include every subagent, fork and workflow agent, each priced at its own model's rates.
  The 🧵 row is the main thread alone, and its 🧠 tells you when *this* context window needs compacting.
  Each subagent row counts its own agent alone.

On a narrow terminal each row's label is shortened first, down to 12 columns; then whole columns drop from every row at once, least important first, so the grid never breaks.
[Layout](docs/layout.md) covers every cell in detail.

## Customizing

`hide` in a [configuration file](docs/options.md#configuration-files), `scope[.group[.metric]]`, hides a row, a group of cells or one cell, the same path on every readout.
The defaults hide nothing, as in the renders above.
See [Hiding](docs/layout.md#hiding).

[Options](docs/options.md) lists every option.

The 💳 row's figures come from the usage source the plugin is configured with (`usage-source`, `auto` by default).
Besides the rate limits Claude Code reports, it can take them from:

* the Claude Usage Tracker app
* an organization API
* a script of your own

See [Usage sources](docs/usage-sources.md).

## Documentation

| | |
|---|---|
| [Layout](docs/layout.md) | every cell on the three readouts in detail, and the colour rules |
| [Accounting](docs/accounting.md) | how the plugin derives costs, plan shares and time |
| [Options](docs/options.md) | every option and environment variable |
| [Usage sources](docs/usage-sources.md) | where plan figures come from, and how to write your own source |
| [Glyphs and terminals](docs/glyphs-and-terminals.md) | how to choose a glyph that keeps the columns aligned |
| [Tests](docs/tests.md) | the test suites and what CI runs |
| [Development](docs/development.md) | how the code is organized, and the style rules |

## License

MIT. See [`LICENSE`](LICENSE).
