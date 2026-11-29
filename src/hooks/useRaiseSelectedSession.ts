"use client";

import { useEffect } from "react";
import { createLatestRunner } from "@/lib/latest-runner";

/** Wait until the selection settles, so arrowing through cards does not shuffle every window. */
export const RAISE_DELAY_MS = 200;

// One raise at a time, newest selection last: a slow raise of an earlier card must not finish
// after the current card's and leave the wrong window behind the dashboard.
const raiseLatest = createLatestRunner(async (pid: number) => {
  await fetch("/api/actions/open", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "raise", pid }),
  });
});

/**
 * While the dashboard has focus, bring the selected session's terminal window right behind it.
 * The terminal app is not activated, so the keyboard stays in the dashboard. Terminals that
 * cannot raise a window above other apps without activation (all but iTerm2) are left alone.
 * For a session in tmux, a raise also switches its tmux client to the session's window and pane.
 */
export function useRaiseSelectedSession(pid: number | null | undefined) {
  useEffect(() => {
    if (!pid) return;
    const timer = setTimeout(() => {
      if (document.hasFocus()) raiseLatest(pid);
    }, RAISE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [pid]);
}
