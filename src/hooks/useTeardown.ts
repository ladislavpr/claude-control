import { useEffect, useRef, useState } from "react";
import type { ClaudeSession, CloseResult } from "@/lib/types";

/** Clean up (a worktree session: also its worktree and branch) or Close (the session and its terminal). */
export type TeardownKind = "cleanup" | "close";
export interface Teardown {
  kind: TeardownKind;
  phase: "confirm" | "working" | "done";
  /** Once done: what the card says happened, and whether it fades out right away (else it stays until the list drops the session). */
  doneText?: string;
  fades?: boolean;
}

/** Unconfirmed, an ask goes away after this. */
const ASK_TIMEOUT_MS = 4000;
/** A confirm this soon after the ask is the second click of a double-click, not a decision. */
const CONFIRM_DELAY_MS = 500;

const CLOSE_DONE: Record<CloseResult["terminal"], string> = {
  closed: "Closed",
  "left-open": "Ended · its terminal stays open",
  none: "Ended",
};

function stop(e: React.MouseEvent) {
  e.preventDefault();
  e.stopPropagation();
}

/** Ending a session from its card: one ask at a time, confirmed by a second click. */
export function useTeardown(session: ClaudeSession) {
  const [teardown, setTeardown] = useState<Teardown | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const askedAt = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);

  const ask = (kind: TeardownKind) => (e: React.MouseEvent) => {
    stop(e);
    clearTimeout(timer.current);
    askedAt.current = Date.now();
    setTeardown({ kind, phase: "confirm" });
    timer.current = setTimeout(() => setTeardown((t) => (t?.phase === "confirm" ? null : t)), ASK_TIMEOUT_MS);
  };

  const cancel = (e: React.MouseEvent) => {
    stop(e);
    clearTimeout(timer.current);
    setTeardown(null);
  };

  const confirm = async (e: React.MouseEvent) => {
    stop(e);
    if (teardown?.phase !== "confirm" || Date.now() - askedAt.current < CONFIRM_DELAY_MS) return;
    clearTimeout(timer.current);
    const { kind } = teardown;
    setTeardown({ kind, phase: "working" });
    const [url, body] =
      kind === "cleanup"
        ? [
            "/api/sessions/cleanup",
            { pid: session.pid, workingDirectory: session.workingDirectory, prUrl: session.prUrl },
          ]
        : ["/api/sessions/close", { pid: session.pid }];
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) return setTeardown(null);
      const terminal = kind === "close" ? ((await res.json()) as CloseResult).terminal : null;
      const doneText = terminal ? CLOSE_DONE[terminal] : "Cleaned up";
      setTeardown({ kind, phase: "done", doneText, fades: terminal !== "left-open" });
    } catch {
      setTeardown(null);
    }
  };

  return { teardown, ask, confirm, cancel };
}
