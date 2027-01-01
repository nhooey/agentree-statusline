// Node.js edge for reading structured progress sidecar files under
// `${XDG_STATE_HOME:-$HOME/.local/state}/agent-runs/*.json` and checking
// process liveness. Pure parsing and rendering live in `agent_runs.ts`.
import { readdirSync, readFileSync } from "node:fs";
import type { Dirent } from "node:fs";
import { joinPath } from "./exact.ts";
import { agentRunsDir, parseAgentRunSidecar } from "./agent_runs.ts";
import type { AgentRunsEnv, AgentRunSnapshot } from "./agent_runs.ts";

const JSON_SUFFIX = ".json";

const isPidAlive = (pid: number): boolean => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    const code = typeof err === "object" && err !== null && "code" in err
      ? (err as { readonly code?: unknown }).code
      : undefined;
    return code === "EPERM";
  }
};

const readSidecarText = (path: string): string | null => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
};

const listSidecarEntries = (dir: string): readonly Dirent[] => {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  } catch {
    return [];
  }
};

/** Read and parse every `*.json` sidecar under `agentRunsDir(env)`, checking
 * PID liveness via `isPidAlive`. Missing/unreadable directories, dotfiles,
 * non-JSON files, and malformed entries are ignored cleanly without failing
 * the batch or spawning subprocesses. */
export function readAgentRunSnapshots(
  env: AgentRunsEnv = process.env,
): readonly AgentRunSnapshot[] {
  const dir = agentRunsDir(env);
  if (dir === null) return [];
  return listSidecarEntries(dir).flatMap((entry): readonly AgentRunSnapshot[] => {
    if (entry.name.startsWith(".") || !entry.name.endsWith(JSON_SUFFIX)) {
      return [];
    }
    if (!entry.isFile() && !entry.isSymbolicLink()) return [];
    const stem = entry.name.slice(0, -JSON_SUFFIX.length);
    const raw = readSidecarText(joinPath(dir, entry.name));
    if (raw === null) return [];
    const run = parseAgentRunSidecar(raw, stem);
    if (run === null) return [];
    return [{ run, pidAlive: isPidAlive(run.pid) }];
  });
}
