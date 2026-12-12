{
  description = "Development-only flake inputs for agentree-statusline";

  inputs = {
    # Named with a `dev-` prefix so `flake-parts` `partitions` (`inputs //
    # extraInputs`) does not shadow the root flake's `nixpkgs`, `flake-parts`,
    # or `systems` inside the `dev` partition, while still deduplicating those
    # transitive inputs within `dev/flake.lock`.
    dev-nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

    dev-flake-parts = {
      url = "github:hercules-ci/flake-parts";
      inputs.nixpkgs-lib.follows = "dev-nixpkgs";
    };

    dev-systems.url = "github:nix-systems/default";

    # The dev-shell skills wiring (`flakeModules.devshellSkills`), which
    # bundles `numtide/devshell`. The skill sources are not inputs here: they
    # live only in `skills-devshell/`'s lock, which the dev shell runs on
    # entry, so neither this flake nor the root flake carries skill inputs.
    agent-skills-nix = {
      url = "github:nhooey/agent-skills-nix";
      inputs = {
        nixpkgs.follows = "dev-nixpkgs";
        flake-parts.follows = "dev-flake-parts";
        systems.follows = "dev-systems";
      };
    };

    declarative-plans = {
      url = "github:nhooey/declarative-plans";
      inputs = {
        nixpkgs.follows = "dev-nixpkgs";
        flake-parts.follows = "dev-flake-parts";
        systems.follows = "dev-systems";
      };
    };

    document-skills = {
      url = "github:nhooey/document-skills";
      inputs = {
        nixpkgs.follows = "dev-nixpkgs";
        flake-parts.follows = "dev-flake-parts";
        systems.follows = "dev-systems";
        agent-skills-nix.follows = "agent-skills-nix";
        treefmt-nix.follows = "treefmt-nix";
      };
    };

    treefmt-nix = {
      url = "github:numtide/treefmt-nix";
      inputs.nixpkgs.follows = "dev-nixpkgs";
    };
  };

  outputs = _: { };
}
