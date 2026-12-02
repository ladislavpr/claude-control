import { execFile } from "child_process";
import { promisify } from "util";
import { PROCESS_TIMEOUT_MS, SUBMIT_DELAY_MS } from "../constants";
import { getAdapter } from "./adapters/registry";
import { shellEscape, shellEscapeDouble } from "./adapters/shared";
import { buildProcessTree, detectTmuxClients, findTerminalInTree } from "./detect";
import { getTmuxBin } from "./tmux-bin";
import type { TerminalApp, TerminalInfo } from "./types";

const execFileAsync = promisify(execFile);

export { getAdapter, registerAdapter } from "./adapters/registry";
export type { CreateSessionOpts, TerminalAdapter } from "./adapters/types";

// ────────────────────────────────────────────────────────────────────────────
// Public API — handles tmux cross-cutting logic, then delegates to adapters
// ────────────────────────────────────────────────────────────────────────────

/** In tmux, show the session's window and pane in its tmux client. */
async function selectTmuxPane(info: TerminalInfo): Promise<void> {
  if (!info.inTmux || !info.tmux) return;
  const windowTarget = `${info.tmux.sessionName}:${info.tmux.windowIndex}`;
  await execFileAsync(getTmuxBin(), ["select-window", "-t", windowTarget], { timeout: PROCESS_TIMEOUT_MS });
  await execFileAsync(getTmuxBin(), ["select-pane", "-t", info.tmux.paneId], { timeout: PROCESS_TIMEOUT_MS });
}

/** Use tmux client TTY (terminal tab's TTY) when in tmux, otherwise the process's TTY. */
function terminalTabInfo(info: TerminalInfo): TerminalInfo {
  return info.inTmux && info.tmux?.clientTty ? { ...info, tty: info.tmux.clientTty } : info;
}

// Focuses and raises reorder the same windows, so they run one at a time, in the order asked.
// A raise (of the card selected a moment ago) must not land after a focus (the Terminal button
// on another card) and put its own window in front.
let windowOps: Promise<unknown> = Promise.resolve();
/** Counts focuses asked for: a raise asked for before the latest focus is out of date. */
let focusRequests = 0;

function oneAtATime<T>(op: () => Promise<T>): Promise<T> {
  const run = windowOps.then(op, op);
  windowOps = run.catch(() => undefined);
  return run;
}

export function focusSession(info: TerminalInfo): Promise<void> {
  focusRequests++;
  return oneAtATime(async () => {
    await selectTmuxPane(info);

    const effectiveInfo = terminalTabInfo(info);
    const adapter = getAdapter(effectiveInfo.app);
    if (adapter) {
      await adapter.focus(effectiveInfo);
    } else if (effectiveInfo.hostApp) {
      // No terminal (e.g. VS Code's Claude Code extension): bring the app it runs in forward, on
      // its most recent window. Opening it with the session's folder could open a new window.
      await execFileAsync("open", ["-a", effectiveInfo.hostApp], { timeout: PROCESS_TIMEOUT_MS });
    }
  });
}

/**
 * Bring the session's terminal window to the front without activating the terminal app: it
 * lands right behind the active app and the keyboard stays there. Does nothing when the
 * terminal cannot do that, or the window is minimized or hidden. In tmux, the client is
 * switched to the session's pane only once its window was raised, so it shows the session.
 */
export function raiseSession(info: TerminalInfo): Promise<void> {
  const focusesBefore = focusRequests;
  return oneAtATime(async () => {
    // A focus asked for since overtakes this raise: the user went to that terminal.
    if (focusRequests !== focusesBefore) return;
    const effectiveInfo = terminalTabInfo(info);
    const adapter = getAdapter(effectiveInfo.app);
    if (!adapter?.raise) return;
    if (await adapter.raise(effectiveInfo)) await selectTmuxPane(info);
  });
}

/**
 * Close the session's terminal tab (in tmux, its pane). False when the terminal cannot close tabs
 * or found none. It reorders windows too (Terminal.app selects the tab), so it waits its turn.
 */
export function closeSession(info: TerminalInfo): Promise<boolean> {
  return oneAtATime(async () => {
    // tmux: kill the pane — the terminal tab hosts the tmux client, which may
    // still show other windows/panes, so leave it alone
    if (info.inTmux && info.tmux) {
      await execFileAsync(getTmuxBin(), ["kill-pane", "-t", info.tmux.paneId], { timeout: PROCESS_TIMEOUT_MS });
      return true;
    }

    const adapter = getAdapter(info.app);
    if (!adapter?.closeSession) return false; // Terminal doesn't support closing tabs
    return (await adapter.closeSession(info)) !== false;
  });
}

export async function sendText(info: TerminalInfo, text: string): Promise<void> {
  // tmux: send directly to the pane — works in background without focus. The text goes literally
  // (-l: a word like "Enter" in it is not a key), and Enter only after a pause, as its own key.
  if (info.inTmux && info.tmux) {
    const paneId = info.tmux.paneId;
    await execFileAsync(getTmuxBin(), ["send-keys", "-t", paneId, "-l", text], { timeout: PROCESS_TIMEOUT_MS });
    await new Promise((resolve) => setTimeout(resolve, SUBMIT_DELAY_MS));
    await execFileAsync(getTmuxBin(), ["send-keys", "-t", paneId, "Enter"], { timeout: PROCESS_TIMEOUT_MS });
    return;
  }

  const adapter = getAdapter(info.app);
  if (!adapter) return;
  await adapter.sendText(info, text);
}

export async function sendKeystroke(info: TerminalInfo, keystroke: string): Promise<void> {
  // tmux: send directly to the pane
  if (info.inTmux && info.tmux) {
    const tmuxKeyMap: Record<string, string> = {
      return: "Enter",
      escape: "Escape",
      up: "Up",
      down: "Down",
      tab: "Tab",
      space: "Space",
    };
    await execFileAsync(getTmuxBin(), ["send-keys", "-t", info.tmux.paneId, tmuxKeyMap[keystroke] ?? keystroke], {
      timeout: PROCESS_TIMEOUT_MS,
    });
    return;
  }

  const adapter = getAdapter(info.app);
  if (!adapter) return;
  await adapter.sendKeystroke(info, keystroke);
}

// ────────────────────────────────────────────────────────────────────────────
// createSession
// ────────────────────────────────────────────────────────────────────────────

export interface CreateSessionPublicOpts {
  terminalApp: TerminalApp;
  openIn: "tab" | "window";
  useTmux: boolean;
  tmuxSession?: string;
  cwd: string;
  prompt?: string;
  initialCommand?: string;
}

export async function createSession(opts: CreateSessionPublicOpts): Promise<void> {
  const { terminalApp, openIn, useTmux, tmuxSession, cwd, prompt, initialCommand } = opts;

  // Build the shell command with proper escaping
  let command = initialCommand || "claude";
  if (prompt) {
    command += ` '${shellEscape(prompt)}'`;
  }
  const cmd = `cd '${shellEscape(cwd)}' && ${command}`;

  // Named tmux session: try adding a window to existing session
  if (useTmux && tmuxSession) {
    try {
      await execFileAsync(getTmuxBin(), ["new-window", "-t", tmuxSession, cmd], { timeout: 10000 });
      // Focus the terminal tab that has the tmux client for this session
      try {
        const [clients, tree] = await Promise.all([detectTmuxClients(), buildProcessTree()]);
        const client = clients.find((c) => c.sessionName === tmuxSession);
        if (client) {
          const termApp = findTerminalInTree(client.pid, tree);
          await focusSession({
            ...termApp,
            pid: client.pid,
            inTmux: false,
            tty: client.tty,
          });
        }
      } catch (err) {
        console.error("focus after new-window failed:", err);
      }
      return;
    } catch {
      // Session doesn't exist — fall through to open a terminal with new-session
    }
  }

  // Build the effective command (wrap in tmux if needed)
  let effectiveCommand: string;
  if (useTmux) {
    const sessionName = tmuxSession || `claude-${Date.now().toString(36).slice(-4)}`;
    effectiveCommand = `tmux new-session -s '${shellEscape(sessionName)}' "${shellEscapeDouble(cmd)}"`;
  } else {
    effectiveCommand = cmd;
  }

  const adapter = getAdapter(terminalApp);
  if (!adapter) throw new Error(`No adapter for terminal: ${terminalApp}`);
  await adapter.createSession(effectiveCommand, { openIn, useTmux, tmuxSession, cwd, prompt });
}

// ────────────────────────────────────────────────────────────────────────────
// listTmuxSessions (not terminal-specific, stays here)
// ────────────────────────────────────────────────────────────────────────────

export async function listTmuxSessions(): Promise<{ name: string; windows: number; attached: boolean }[]> {
  try {
    const { stdout } = await execFileAsync(
      getTmuxBin(),
      ["list-sessions", "-F", "#{session_name}\t#{session_windows}\t#{session_attached}"],
      { timeout: PROCESS_TIMEOUT_MS },
    );
    return stdout
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const parts = line.split("\t");
        return {
          name: parts[0],
          windows: parseInt(parts[1] ?? "0", 10),
          attached: parts[2] === "1",
        };
      });
  } catch {
    return [];
  }
}
