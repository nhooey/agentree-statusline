// Node.js edge for reading the `resource-gate` status.json snapshot and
// checking daemon PID liveness. Pure parsing and rendering live in
// `resource_gate.ts`.
import { readFileSync } from "node:fs";
import {
  parseResourceGateStatus, resourceGateStatusPath,
} from "./resource_gate.ts";
import type {
  ResourceGateEnv, ResourceGateSnapshot,
} from "./resource_gate.ts";

/** Check whether `pid` is alive using POSIX signal 0.
 * Never spawns a subprocess or modifies process state. */
export function isPidAlive(pid: number): boolean {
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
}

/** Read and parse `status.json` from the resolved path, checking `daemon_pid`
 * liveness. Returns null on missing, unreadable, or malformed files. */
export function readResourceGateSnapshot(
  env: ResourceGateEnv = process.env,
): ResourceGateSnapshot | null {
  const path = resourceGateStatusPath(env);
  if (path === null) return null;
  const raw = readStatusFile(path);
  if (raw === null) return null;
  const status = parseResourceGateStatus(raw);
  if (status === null) return null;
  return { status, pidAlive: isPidAlive(status.daemon_pid) };
}

function readStatusFile(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}
