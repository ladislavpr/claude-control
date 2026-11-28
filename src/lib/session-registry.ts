import { access, readdir, readFile } from "fs/promises";
import { homedir } from "os";
import { join } from "path";
import { workingDirToProjectDir } from "./paths";
import { SessionStatus } from "./types";

/** Claude Code keeps one `<pid>.json` per running session here (the data behind `claude agents`). */
export const SESSIONS_DIR = join(homedir(), ".claude", "sessions");

/** What Claude Code's own session registry says about one running `claude` process. */
export interface RegistryEntry {
  /** Live status, or null when Claude Code reports a value this app does not know. */
  status: SessionStatus | null;
  sessionId: string;
  cwd: string;
  /** The session's transcript, or null when it does not exist (yet). */
  transcriptPath: string | null;
}

const REGISTRY_TO_STATUS: Record<string, SessionStatus> = {
  busy: "working",
  idle: "idle",
  // Set only while a permission prompt or another question actually waits for the user.
  waiting: "waiting",
};

/**
 * Map a registry status to this app's status.
 * @param registryStatus - The `status` field of a registry file
 * @returns The app status, or null for an unknown value (the caller falls back to heuristics)
 */
export function classifyRegistryStatus(registryStatus: unknown): SessionStatus | null {
  return typeof registryStatus === "string" ? (REGISTRY_TO_STATUS[registryStatus] ?? null) : null;
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function readEntry(
  filePath: string,
  toProjectDir: (cwd: string) => string,
): Promise<[number, RegistryEntry] | null> {
  let data: { pid?: unknown; sessionId?: unknown; cwd?: unknown; status?: unknown };
  try {
    data = JSON.parse(await readFile(filePath, "utf-8"));
  } catch {
    // Missing, half-written or not JSON: skip, the next poll reads it again.
    return null;
  }
  const { pid, sessionId, cwd } = data;
  if (typeof pid !== "number" || typeof sessionId !== "string" || typeof cwd !== "string") return null;

  const transcript = join(toProjectDir(cwd), `${sessionId}.jsonl`);
  return [
    pid,
    {
      status: classifyRegistryStatus(data.status),
      sessionId,
      cwd,
      transcriptPath: (await exists(transcript)) ? transcript : null,
    },
  ];
}

export interface SessionRegistry {
  /** Parsed entries by PID. */
  entries: Map<number, RegistryEntry>;
  /**
   * PIDs that have a registry file, parsed or not. Every real session has one; helper processes
   * that are also named `claude` (e.g. the Claude in Chrome bridge, `claude --chrome-native-host`)
   * do not. A file caught half-written still counts, so its session does not vanish for a poll.
   */
  pids: Set<number>;
}

/**
 * Read Claude Code's session registry. Read-only: nothing is written or deleted.
 * Files for processes that no longer run are simply never looked up.
 * @param dir - Registry directory; tests pass a temp dir
 * @param toProjectDir - Maps a session cwd to its transcript directory under ~/.claude/projects
 * @returns The registry, or null when it does not exist (older Claude Code)
 */
export async function readSessionRegistry(
  dir: string = SESSIONS_DIR,
  toProjectDir: (cwd: string) => string = workingDirToProjectDir,
): Promise<SessionRegistry | null> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return null;
  }
  const files = names.filter((name) => /^\d+\.json$/.test(name));
  const entries = await Promise.all(files.map((name) => readEntry(join(dir, name), toProjectDir)));
  return {
    entries: new Map(entries.filter((entry): entry is [number, RegistryEntry] => entry !== null)),
    pids: new Set(files.map((name) => parseInt(name, 10))),
  };
}

/**
 * Keep the `claude` processes that are sessions. With a registry, that is the ones with a
 * registry file; without one (older Claude Code), every process, as before.
 * @param pids - PIDs of processes named `claude`
 * @param registry - Result of readSessionRegistry
 */
export function sessionPids(pids: number[], registry: SessionRegistry | null): number[] {
  return registry ? pids.filter((pid) => registry.pids.has(pid)) : pids;
}
