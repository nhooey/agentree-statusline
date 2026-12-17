{
  inputs,
  self,
  ...
}:
{
  imports = [
    inputs.devshell.flakeModule
    inputs.treefmt-nix.flakeModule
  ];

  perSystem =
    { pkgs, system, ... }:
    let
      # The one Node: the plugin's node_modules are built with it, and the
      # dev shell runs it.
      nodejs = pkgs.nodejs_26;

      # plugins/agentree-statusline/'s npm dependencies (TypeScript, Node's
      # types), each fetched by the integrity hash its package-lock.json
      # records: no `npm ci`, and no hash to keep beside the lock. Built from
      # the two files alone, so an edit elsewhere in the plugin rebuilds
      # nothing.
      pluginNodeModules = pkgs.importNpmLock.buildNodeModules {
        package = builtins.fromJSON (builtins.readFile ../plugins/agentree-statusline/package.json);
        packageLock = builtins.fromJSON (
          builtins.readFile ../plugins/agentree-statusline/package-lock.json
        );
        inherit nodejs;
      };

      plansPkg = inputs.declarative-plans.packages.${system}.plans;
      markdownSentencePerLinePkg = inputs.document-skills.packages.${system}.markdown-sentence-per-line;
    in
    {
      devshells = {
        default = {
          name = "agentree-statusline";
          motd = ''
            {bold}{14}📊 Entering the agentree-statusline dev shell{reset}
            Run {bold}menu{reset} to list available commands.
          '';
          packages = [
            nodejs
            pkgs.babashka
            pkgs.git
            # For the scripts under scripts/: usage-dev and the fixture and
            # palette reviews.
            pkgs.python3
            plansPkg
            markdownSentencePerLinePkg
          ];
          env = [
            {
              name = "PLUGIN_NODE_MODULES";
              value = "${pluginNodeModules}/node_modules";
            }
          ];
          devshell.startup.link-node-modules.text = builtins.readFile ../scripts/link-node-modules.sh;
          # One tool, scripts/usage-dev.py, holds the repository's commands
          # (`usage-dev --list`); the menu adds the two run most.
          commands = [
            # check
            {
              category = "check";
              name = "check";
              help = "run nix flake check";
              command = "nix flake check";
            }
            {
              category = "check";
              name = "fmt";
              help = "format the repository with treefmt";
              command = "nix fmt";
            }

            # dev
            {
              category = "dev";
              name = "plugin-build";
              help = "build the plugin a `--plugin-dir result-plugin` session loads, then /reload-plugins there; new files need `git add` first";
              command = ''nix build "$PRJ_ROOT#plugin" --out-link "$PRJ_ROOT/result-plugin"'';
            }
            {
              category = "dev";
              name = "usage-dev";
              help = "test, generate, draw and update: usage-dev --list names each command";
              command = ''python3 "$PRJ_ROOT/scripts/usage-dev.py" "$@"'';
            }

            # nix
            {
              category = "nix";
              name = "update-flake";
              help = "update flake.lock and dev/flake.lock";
              command = ''nix flake update --flake "$PRJ_ROOT" && nix flake update --flake "$PRJ_ROOT/dev"'';
            }

            # test
            {
              category = "test";
              name = "tests";
              help = "run every suite, or the ones named; --repeat N to catch a flake (usage-dev test)";
              command = ''python3 "$PRJ_ROOT/scripts/usage-dev.py" test "$@"'';
            }
            {
              category = "test";
              name = "typecheck";
              help = "type-check the plugin (usage-dev typecheck)";
              command = ''python3 "$PRJ_ROOT/scripts/usage-dev.py" typecheck "$@"'';
            }
          ];
        };

        # Opt-in structural analysis shell kept separate from devshells.default
        # so routine direnv activation stays lean.
        analysis = {
          name = "agentree-statusline-analysis";
          motd = "agentree-statusline-analysis — run 'menu' to list commands.";
          packages = [
            pkgs.cargo
            pkgs.rustc
          ];
          commands = [
            # analysis
            {
              category = "analysis";
              help = "Search code structurally by AST pattern";
              package = pkgs.ast-grep;
            }
            {
              category = "analysis";
              help = "Detect unused Cargo dependencies";
              package = pkgs.cargo-machete;
            }
            {
              category = "analysis";
              help = "Inspect Rust module trees and dependency graphs";
              package = pkgs.cargo-modules;
            }
            {
              category = "analysis";
              help = "Explore Nix derivation and runtime closures";
              package = pkgs.nix-tree;
            }
          ];
        };
      };

      checks = {
        # Every suite tests/all.sh runs that a build can (scripts/check-tests.sh
        # names those left out), with the fixture generators checked too.
        tests =
          pkgs.runCommand "agentree-statusline-tests"
            {
              nativeBuildInputs = [
                nodejs
                pkgs.git
                pkgs.python3
              ];
              src = self;
              pluginNodeModules = "${pluginNodeModules}/node_modules";
            }
            ''
              bash ${../scripts/check-tests.sh}
              touch $out
            '';

        plans =
          pkgs.runCommand "plans-check"
            {
              nativeBuildInputs = [
                plansPkg
                pkgs.jq
              ];
            }
            ''
              set -euo pipefail
              out_json=$(plans -C ${self} check --json)
              echo "$out_json"
              jq -e '.ok == true and (.errors | length == 0) and (.warnings | length == 0)' <<<"$out_json" >/dev/null
              touch "$out"
            '';

        terminal-width =
          let
            pkg = self.packages.${system}.terminal-width;
          in
          pkgs.runCommand "terminal-width-check"
            {
              nativeBuildInputs = [ pkgs.jq ];
            }
            ''
              set -euo pipefail
              jq -e '.name == "terminal-width" and .types == "./types/index.d.ts"' ${pkg}/.claude-plugin/plugin.json >/dev/null
              jq -e '.modules == ["./register.ts"]' ${pkg}/hooks/hooks.json >/dev/null
              test -f ${pkg}/hooks/register.ts
              test -f ${pkg}/types/index.d.ts
              test ! -e ${pkg}/tests
              test ! -e ${pkg}/tsconfig.json
              touch "$out"
            '';
      };

      treefmt = {
        projectRootFile = "flake.nix";
        programs.nixfmt.enable = true;
        settings.formatter.markdown-sentence-per-line = {
          command = pkgs.lib.getExe markdownSentencePerLinePkg;
          includes = [ "*.md" ];
        };
      };
    };
}
