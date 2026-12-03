{
  description = "agentree-statusline dev-shell skill set — an isolated sub-flake invoked at RUNTIME by the root devShell, never a root input. The skill sources (agent-skills-nixpkgs' claude-code-tools combination and the Python addition) live only in THIS flake's lock, so the root flake stays a leaf with zero skill inputs and transitive consumers never drag the skill mesh in.";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    systems.url = "github:nix-systems/default";

    # `agent-skills-nix` is the builder library, not a skill — it provides
    # `mkDevshellSkillsFlake`.
    agent-skills-nix = {
      url = "github:nhooey/agent-skills-nix";
      inputs.nixpkgs.follows = "nixpkgs";
    };

    # Every input below this divider is a skill source.

    # agent-skills-nixpkgs' combinations; this repository takes its family's,
    # `claude-code-tools`.
    agent-skills-nixpkgs-combinations = {
      url = "github:nhooey/agent-skills-nixpkgs?dir=sources/combinations";
      inputs.nixpkgs.follows = "nixpkgs";
    };

    # Python style, for the scripts under tools/: Python is a language the
    # rest of the Claude Code tools family doesn't use.
    python-skills = {
      url = "github:nhooey/python-skills";
      inputs.nixpkgs.follows = "nixpkgs";
    };
  };

  outputs =
    {
      nixpkgs,
      agent-skills-nix,
      ...
    }@inputs:
    agent-skills-nix.lib.mkDevshellSkillsFlake {
      inherit nixpkgs;
      systems = import inputs.systems;
      name = "agentree-statusline-skills";
      sources = [
        { source = inputs.agent-skills-nixpkgs-combinations.combinations.claude-code-tools; }
        {
          source = inputs.python-skills;
          skills = [ "python-hygiene-functional-style" ];
        }
      ];
    };
}
