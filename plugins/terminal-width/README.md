# terminal-width

A Claude Code plugin that tells the model how wide the terminal is.

The model can't measure the terminal itself: in its Bash shell `$COLUMNS` is 0 and `tput cols` says 80 whatever the window is, so it guesses, and writes tables that wrap badly.
This plugin reads the width Claude Code draws the prompt band at, and before a prompt goes out, when the width has changed since the model was last told, adds one line to the conversation: "The terminal is N columns wide."
The note goes in the conversation rather than the system prompt, since a thread's system prompt is fixed once sent.

It draws nothing and changes nothing else.

## Install

```text
/plugin marketplace add nhooey/agentree-statusline
/plugin install terminal-width@agentree-statusline
```

## Develop

From the repository root:

```sh
nix build .#terminal-width
claude plugin validate plugins/terminal-width
claude plugin test plugins/terminal-width
```

Type-checking with `tsc -p plugins/terminal-width` needs the API types Claude Code writes to `plugins/terminal-width/.claude-plugin/types/` the first time it loads the plugin.
