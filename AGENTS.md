# agentree-statusline

Three readouts for Claude Code that show a session's cost, its plan usage, where the time went and what each subagent is doing, all on one grid.
They are the `agentree-statusline` plugin in `plugins/agentree-statusline/` (TypeScript), which draws the rows above the prompt and under the footer line.
The `terminal-width` companion plugin in `plugins/terminal-width/` (TypeScript, exposed as `packages.terminal-width`) tells the model the terminal's width when it changes.
The TypeScript under `scripts/` is development tooling only.
See `README.md`.

## Build and test

Enter the dev shell with `nix develop` (or direnv); project skills are declared in `.agents/skills.yaml`.
Then:

- `tests`: every suite, or the ones named (`usage-dev test`).
- `typecheck`: type-check the plugin's TypeScript (`usage-dev typecheck`).
- `usage-dev`: every other command: regenerating the option docs, fixtures, goldens and cases, drawing figures, the manual checks; `usage-dev --list` names them.
- `check`: `nix flake check`: formatting (treefmt) and the suites a build can run (`scripts/check-tests.sh`).
- `plugin-build`: build the plugin's runtime files into `result-plugin`, a link into the Nix store. A session started with `claude --plugin-dir result-plugin` runs that build, so edits under `plugins/agentree-statusline/` reach it only after `plugin-build` and `/reload-plugins` there. A new file needs `git add` before it is built.

`menu` lists the dev shell's other commands.
