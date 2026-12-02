import { NextResponse } from "next/server";
import { isClaudeProcess, killClaudeProcess } from "@/lib/process-utils";
import { closeSession, resolveTerminal, type TerminalInfo } from "@/lib/terminal";

/**
 * Ends a session and closes its terminal tab (in tmux, its pane). The worktree, branch and other
 * tabs stay: that is what clean up is for.
 */
export async function POST(request: Request) {
  try {
    const { pid } = (await request.json()) as { pid: unknown };

    if (!Number.isInteger(pid) || (pid as number) <= 0) {
      return NextResponse.json({ error: "Missing or invalid pid" }, { status: 400 });
    }
    if (!(await isClaudeProcess(pid as number))) {
      return NextResponse.json({ error: "PID is not a claude process" }, { status: 403 });
    }

    // Found before the kill: detection needs the live process to find its TTY.
    let terminal: TerminalInfo | null = null;
    try {
      terminal = await resolveTerminal(pid as number);
    } catch {
      // The tab stays open; the session still ends.
    }

    // Ended first, so the terminal does not ask whether to close a tab with a running process.
    await killClaudeProcess(pid as number);
    if (terminal) await closeSession(terminal).catch(() => {});

    return NextResponse.json({ ok: true });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
