"use client";

import { useEffect } from "react";

/** Wait until the selection settles, so arrowing through cards does not shuffle every window. */
export const RAISE_DELAY_MS = 200;

/**
 * While the dashboard has focus, bring the selected session's terminal window right behind it.
 * The terminal app is not activated, so the keyboard stays in the dashboard. Terminals that
 * cannot raise a window above other apps without activation (all but iTerm2) are left alone.
 */
export function useRaiseSelectedSession(pid: number | null | undefined) {
  useEffect(() => {
    if (!pid) return;
    const timer = setTimeout(() => {
      if (!document.hasFocus()) return;
      fetch("/api/actions/open", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "raise", pid }),
      }).catch((err: unknown) => console.error("Raising the session's terminal failed:", err));
    }, RAISE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [pid]);
}
