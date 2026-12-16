{
  description = "Your Claude Code session and its subagents as a live tree above the prompt, with cost, plan usage and timing.";

  inputs = {
    # Rolling, for a current Node: the plugin's tests run TypeScript straight
    # through `node --test`, and its TypeScript 7 wants a recent runtime.
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    flake-parts = {
      url = "github:hercules-ci/flake-parts";
      inputs.nixpkgs-lib.follows = "nixpkgs";
    };
    systems.url = "github:nix-systems/default";
  };

  outputs =
    {
      nixpkgs,
      flake-parts,
      systems,
      ...
    }@inputs:
    flake-parts.lib.mkFlake { inherit inputs; } {
      systems = import systems;

      # Partition development-only outputs (`checks`, `devShells`, `formatter`)
      # into `./dev`, keeping `declarative-plans`, `devshell`,
      # `document-skills`, and `treefmt-nix` out of the root `flake.lock` for
      # downstream consumers.
      imports = [
        inputs.flake-parts.flakeModules.partitions
      ];

      partitionedAttrs = {
        checks = "dev";
        devShells = "dev";
        formatter = "dev";
      };

      partitions.dev = {
        extraInputsFlake = ./dev;
        module = ./dev/flake-module.nix;
      };

      perSystem =
        { pkgs, ... }:
        {
          # The plugin as the engine loads it: its manifest, hooks, sources,
          # state contract and defaults, without its tests, scripts or
          # node_modules.  A session started with `--plugin-dir result-plugin`
          # runs this build, so an edit under plugins/agentree-statusline/
          # reaches it only after `plugin-build` and /reload-plugins.
          packages.plugin = pkgs.runCommand "agentree-statusline-plugin" {
            src = pkgs.lib.fileset.toSource {
              root = ./plugins/agentree-statusline;
              fileset = pkgs.lib.fileset.unions [
                ./plugins/agentree-statusline/.claude-plugin/plugin.json
                ./plugins/agentree-statusline/defaults
                ./plugins/agentree-statusline/hooks
                ./plugins/agentree-statusline/src
                ./plugins/agentree-statusline/types
              ];
            };
          } "cp -R $src $out";

          # The terminal-width plugin as the engine loads it: its manifest,
          # hooks, and state contract, without its tests or tsconfig.
          packages.terminal-width = pkgs.runCommand "terminal-width-plugin" {
            src = pkgs.lib.fileset.toSource {
              root = ./plugins/terminal-width;
              fileset = pkgs.lib.fileset.unions [
                ./plugins/terminal-width/.claude-plugin/plugin.json
                ./plugins/terminal-width/hooks
                ./plugins/terminal-width/types
              ];
            };
          } "cp -R $src $out";
        };
    };
}
