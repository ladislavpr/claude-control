import { execFile } from "child_process";
import { promisify } from "util";
import { PROCESS_TIMEOUT_MS } from "./constants";
import { buildProcessTree, closeSession, detectAllTmuxPanes, detectTerminal, type TerminalInfo } from "./terminal";
import type { ProcessTreeEntry } from "./terminal/types";

const execFileAsync = promisify(execFile);

/** A session's terminal tab (in tmux, its pane), found while the session still runs. */
export interface SessionTerminal {
  info: TerminalInfo;
  /** claude's ancestors on its tty, nearest first: its shell, `login`, a wrapper like caffeinate. */
  ancestors: number[];
}

/** PID → parent PID of everything on a tty (e.g. "/dev/ttys007"), or null when ps cannot tell. */
async function processesOnTty(tty: string): Promise<Map<number, number> | null> {
  let stdout: string;
  try {
    ({ stdout } = await execFileAsync("ps", ["-t", tty.replace(/^\/dev\//, ""), "-o", "pid=,ppid="], {
      timeout: PROCESS_TIMEOUT_MS,
    }));
  } catch (error) {
    // ps exits with 1, printing nothing, when the tty is gone.
    const partial = (error as { stdout?: unknown }).stdout;
    if (typeof partial !== "string") return null;
    stdout = partial;
  }
  const processes = new Map<number, number>();
  for (const line of stdout.split("\n")) {
    const m = line.trim().match(/^(\d+)\s+(\d+)$/);
    if (m) processes.set(Number(m[1]), Number(m[2]));
  }
  return processes;
}

/** claude's ancestors that run on its tty, nearest first. */
export function ancestorsOnTty(pid: number, tree: Map<number, ProcessTreeEntry>, onTty: Set<number>): number[] {
  const ancestors: number[] = [];
  for (let p = tree.get(pid)?.ppid; p && p > 1 && onTty.has(p); p = tree.get(p)?.ppid) ancestors.push(p);
  return ancestors;
}

/**
 * Whether the tab may be closed, given what runs on its tty (PID → parent) after claude ended:
 * - one of claude's ancestors must still be there: otherwise the tab closed itself, and its tty
 *   may already be a new tab's;
 * - none of them may have another child (a suspended claude, `npm run dev &`): closing would kill
 *   it. Processes that left the shell (a prompt's helper daemon, now under launchd) do not count.
 */
export function mayCloseTerminal(left: Map<number, number> | null, ancestors: number[]): boolean {
  if (!left || !ancestors.some((p) => left.has(p))) return false;
  return [...left].every(([pid, ppid]) => !ancestors.includes(ppid) || ancestors.includes(pid));
}

/** The session's terminal, or null when it has none (no tty, e.g. VS Code's extension). */
export async function findSessionTerminal(pid: number): Promise<SessionTerminal | null> {
  const [tree, panes] = await Promise.all([buildProcessTree(), detectAllTmuxPanes()]);
  const info = await detectTerminal(pid, tree, panes);
  if (!info.tty) return null;
  const onTty = await processesOnTty(info.tty);
  return { info, ancestors: onTty ? ancestorsOnTty(pid, tree, new Set(onTty.keys())) : [] };
}

/** Closes the terminal of a session that has ended, unless something else runs in it. True once closed. */
export async function closeSessionTerminal({ info, ancestors }: SessionTerminal): Promise<boolean> {
  const left = await processesOnTty(info.tty);
  if (!mayCloseTerminal(left, ancestors)) return false;
  // kitty finds the window by a process in it: claude has ended, its shell has not.
  return closeSession({ ...info, pid: ancestors.find((p) => left!.has(p))! });
}
