import { execFile } from "child_process";
import { promisify } from "util";
import { PROCESS_TIMEOUT_MS } from "./constants";
import type { ProcessTreeEntry } from "./terminal/types";

const execFileAsync = promisify(execFile);

export interface ProcessInfo {
  pid: number;
  workingDirectory: string | null;
  cpuPercent: number;
}

/**
 * Parse `lsof -Fpn -d cwd` output: p<pid>\nfcwd\nn<path> per process. `f` lines are
 * intentionally skipped since we only need `p` (PID) and `n` (path).
 */
export function parseLsofCwds(stdout: string): Map<number, string> {
  const result = new Map<number, string>();
  let currentPid: number | null = null;
  for (const line of stdout.split("\n")) {
    if (line.startsWith("p")) {
      currentPid = parseInt(line.slice(1), 10);
    } else if (line.startsWith("n") && currentPid !== null) {
      result.set(currentPid, line.slice(1));
      currentPid = null;
    }
  }
  return result;
}

/**
 * Get working directories for multiple PIDs in a single `lsof` call.
 * - `-a` ANDs the filters: only the cwd of these PIDs. Without it lsof ORs them and inspects the
 *   cwd of every process on the machine, which is slow and can hang on an unreachable network or
 *   cloud drive (e.g. while offline).
 * - `-b` avoids kernel calls that can block, `-n -P` skips host/port lookups, `-w` warnings.
 * - lsof exits with 1 when one of the PIDs has exited, but still prints the others: use them.
 */
export async function getBatchWorkingDirectories(pids: number[]): Promise<Map<number, string>> {
  if (pids.length === 0) return new Map();
  let stdout = "";
  try {
    ({ stdout } = await execFileAsync(
      "lsof",
      ["-a", "-b", "-n", "-P", "-w", "-p", pids.join(","), "-Fpn", "-d", "cwd"],
      {
        timeout: PROCESS_TIMEOUT_MS,
      },
    ));
  } catch (error) {
    const partial = (error as { stdout?: unknown }).stdout;
    stdout = typeof partial === "string" ? partial : "";
  }
  return parseLsofCwds(stdout);
}

/**
 * Check whether a PID belongs to a "claude" process.
 * Returns true only when the process exists and its command name is "claude".
 */
export async function isClaudeProcess(pid: number): Promise<boolean> {
  try {
    const { stdout } = await execFileAsync("ps", ["-o", "comm=", "-p", String(pid)], {
      timeout: PROCESS_TIMEOUT_MS,
    });
    const comm = stdout.trim();
    const basename = comm.includes("/") ? comm.split("/").pop() || comm : comm;
    return basename === "claude";
  } catch {
    return false;
  }
}

/**
 * End a claude process: SIGTERM, and SIGKILL if it still runs a second later. Returns false,
 * killing nothing, when the PID is not a claude process (any more).
 */
export async function killClaudeProcess(pid: number): Promise<boolean> {
  if (!(await isClaudeProcess(pid))) return false;
  try {
    process.kill(pid, "SIGTERM");
    await new Promise((r) => setTimeout(r, 1000));
    // Still there, and still claude: a PID is not reused that fast, but checking costs nothing.
    if (await isClaudeProcess(pid)) process.kill(pid, "SIGKILL");
  } catch (error) {
    // ESRCH: it has exited. Anything else (EPERM) means it was not ended.
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
  return true;
}

/**
 * Build ProcessInfo for all given PIDs using the process tree + one lsof call.
 * The tree (from buildProcessTree) provides comm and %cpu; lsof provides cwds.
 * Since findClaudePidsFromTree already filters by `comm === "claude"`, the
 * Claude.app desktop process (comm "Claude" or "Electron") never reaches here.
 */
export async function getAllProcessInfos(
  pids: number[],
  processTree: Map<number, ProcessTreeEntry>,
): Promise<ProcessInfo[]> {
  if (pids.length === 0) return [];

  const cwds = await getBatchWorkingDirectories(pids);

  const results: ProcessInfo[] = [];
  for (const pid of pids) {
    const entry = processTree.get(pid);
    if (!entry) continue;

    results.push({
      pid,
      workingDirectory: cwds.get(pid) ?? null,
      cpuPercent: entry.cpuPercent,
    });
  }
  return results;
}
