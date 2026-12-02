import { NextResponse } from "next/server";
import { killClaudeProcess } from "@/lib/process-utils";
import { closeSessionTerminal, findSessionTerminal, type SessionTerminal } from "@/lib/session-terminal";
import type { CloseResult } from "@/lib/types";

/**
 * Ends a session and closes its terminal tab (in tmux, its pane). The worktree, branch and other
 * tabs stay: that is what clean up is for.
 */
export async function POST(request: Request) {
  try {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }
    const pid = (body as { pid?: unknown } | null)?.pid;
    if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) {
      return NextResponse.json({ error: "Missing or invalid pid" }, { status: 400 });
    }

    // Found while the session runs (detection needs its live process); this only reads.
    let terminal: SessionTerminal | null = null;
    try {
      terminal = await findSessionTerminal(pid);
    } catch {
      // The session still ends; its tab stays.
    }

    // Ended first, so the terminal does not ask whether to close a tab with a running process.
    if (!(await killClaudeProcess(pid))) {
      return NextResponse.json({ error: "PID is not a claude process" }, { status: 403 });
    }
    const closed = terminal ? await closeSessionTerminal(terminal).catch(() => false) : false;

    const result: CloseResult = { ok: true, terminal: !terminal ? "none" : closed ? "closed" : "left-open" };
    return NextResponse.json(result);
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
