"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { openUrl, sendKeystrokeAction } from "@/lib/actions";
import { flattenGroupedSessions } from "@/lib/group-sessions";
import { ClaudeSession, ViewMode } from "@/lib/types";
import { useSettings } from "./useSettings";

/** Marks a session card or list row: clicks inside it never deselect (see the click handler). */
const SESSION_CARD_ATTR = "data-session-card";

interface UseKeyboardShortcutsOptions {
  sessions: ClaudeSession[];
  targetScreen?: number | null;
  onNewGlobal?: () => void;
  onNewInRepo?: (repoPath: string, repoName: string) => void;
  onApproveReject?: (sessionId: string, action: "approve" | "reject") => void;
  onViewModeChange?: (mode: ViewMode) => void;
  onStartEdit?: (sessionId: string) => void;
  staleCount?: number;
  hideStale?: boolean;
  onToggleHideStale?: () => void;
}

export function useKeyboardShortcuts({
  sessions,
  targetScreen,
  onNewGlobal,
  onNewInRepo,
  onApproveReject,
  onViewModeChange,
  onStartEdit,
  staleCount,
  hideStale,
  onToggleHideStale,
}: UseKeyboardShortcutsOptions) {
  // The selection follows the session, not its position: a poll that re-sorts the list, or a
  // session that ends or goes stale, must not move the highlight to another card (and raise that
  // card's terminal). A selected session that disappears simply leaves nothing selected.
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [actionFeedback, setActionFeedback] = useState<{ label: string; color: string } | null>(null);
  const { editorAvailable, gitGuiAvailable } = useSettings();

  // Use the same grouped+flattened order as the grid renders
  const orderedSessions = useMemo(() => flattenGroupedSessions(sessions), [sessions]);

  const foundIndex = selectedId === null ? -1 : orderedSessions.findIndex((s) => s.id === selectedId);
  const selectedIndex = foundIndex >= 0 ? foundIndex : null;
  const selectedSession = selectedIndex !== null ? orderedSessions[selectedIndex] : null;

  /** Select by position in the grid order (keys, clicks); stored as the session's id. */
  const setSelectedIndex = useCallback(
    (next: number | null | ((prev: number | null) => number | null)) => {
      setSelectedId((prevId) => {
        const prevIndex = prevId === null ? -1 : orderedSessions.findIndex((s) => s.id === prevId);
        const nextIndex = typeof next === "function" ? next(prevIndex >= 0 ? prevIndex : null) : next;
        return nextIndex === null ? null : (orderedSessions[nextIndex]?.id ?? null);
      });
    },
    [orderedSessions],
  );

  const flash = useCallback((label: string, color: string = "blue") => {
    setActionFeedback({ label, color });
    setTimeout(() => setActionFeedback(null), 1200);
  }, []);

  const openAction = useCallback(
    async (action: string, session: ClaudeSession) => {
      try {
        await fetch("/api/actions/open", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action,
            path: session.workingDirectory,
            pid: session.pid,
            targetScreen: targetScreen ?? undefined,
          }),
        });
      } catch (err) {
        console.error("Action failed:", err);
      }
    },
    [targetScreen],
  );

  const sendKeystroke = useCallback(async (pid: number, keystroke: string) => {
    try {
      await sendKeystrokeAction(pid, keystroke);
    } catch (err) {
      console.error("Keystroke failed:", err);
    }
  }, []);

  // A click outside the sessions deselects. Clicks on controls (buttons, links, fields) and in
  // dialogs keep the selection: they act on it, or on something unrelated. So does a click whose
  // element React already removed: it can no longer tell where it was.
  useEffect(() => {
    function handleClick(e: MouseEvent) {
      const target = e.target instanceof Element ? e.target : null;
      if (!target?.isConnected) return;
      if (target.closest(`[${SESSION_CARD_ATTR}], button, a, input, textarea, select, label, [data-keep-selection]`))
        return;
      setSelectedId(null);
    }
    window.addEventListener("click", handleClick);
    return () => window.removeEventListener("click", handleClick);
  }, []);

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      // Don't capture when typing in inputs
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

      // Cmd+N / Cmd+Shift+N: new session
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "n") {
        e.preventDefault();
        if (e.shiftKey) {
          onNewGlobal?.();
        } else if (selectedSession) {
          const repoPath = selectedSession.parentRepo || selectedSession.workingDirectory;
          const repoName = repoPath.split("/").filter(Boolean).pop() || repoPath;
          onNewInRepo?.(repoPath, repoName);
        } else {
          onNewGlobal?.();
        }
        return;
      }

      // Cmd+1, Cmd+2, etc. for view mode switching
      if ((e.metaKey || e.ctrlKey) && !e.altKey) {
        const viewModes: ViewMode[] = ["grid", "list"];
        const idx = parseInt(e.key, 10) - 1;
        if (idx >= 0 && idx < viewModes.length) {
          e.preventDefault();
          onViewModeChange?.(viewModes[idx]);
          return;
        }
      }

      if (e.metaKey || e.ctrlKey || e.altKey) return;

      // Arrow Up/Down: navigate sessions
      if (e.key === "ArrowDown") {
        if (orderedSessions.length === 0) return;
        e.preventDefault();
        setSelectedIndex((prev) => {
          if (prev === null) return 0;
          if (prev >= orderedSessions.length - 1) return 0;
          return prev + 1;
        });
        return;
      }
      if (e.key === "ArrowUp") {
        if (orderedSessions.length === 0) return;
        e.preventDefault();
        setSelectedIndex((prev) => {
          if (prev === null || prev === 0) return orderedSessions.length - 1;
          return prev - 1;
        });
        return;
      }

      // Tab / Shift+Tab: cycle through sessions
      if (e.key === "Tab") {
        if (orderedSessions.length === 0) return;
        e.preventDefault();
        setSelectedIndex((prev) => {
          if (e.shiftKey) {
            // Shift+Tab: go backward
            if (prev === null || prev === 0) return orderedSessions.length - 1;
            return prev - 1;
          } else {
            // Tab: go forward
            if (prev === null) return 0;
            if (prev >= orderedSessions.length - 1) return 0;
            return prev + 1;
          }
        });
        return;
      }

      // Number keys 1-9: select session
      if (e.key >= "1" && e.key <= "9") {
        const idx = parseInt(e.key) - 1;
        if (idx < orderedSessions.length) {
          e.preventDefault();
          setSelectedIndex((prev) => (prev === idx ? null : idx));
        }
        return;
      }

      // Escape: deselect
      if (e.key === "Escape") {
        e.preventDefault();
        setSelectedIndex(null);
        return;
      }

      // S: toggle stale visibility (app-level, only when stale sessions exist).
      // No flash feedback — the header pill state change is enough, and a flash
      // would slow down rapid toggling.
      if (e.key.toLowerCase() === "s" && !e.shiftKey && onToggleHideStale && (staleCount ?? 0) > 0) {
        e.preventDefault();
        onToggleHideStale();
        return;
      }

      // Actions on selected session
      if (selectedSession === null) return;

      switch (e.key.toLowerCase()) {
        case "enter":
          if (selectedSession.pid) {
            e.preventDefault();
            openAction("focus", selectedSession);
            flash("Terminal");
          }
          break;
        case "e":
          if (editorAvailable) {
            e.preventDefault();
            openAction("editor", selectedSession);
            flash("Editor");
          }
          break;
        case "g":
          if (gitGuiAvailable) {
            e.preventDefault();
            openAction("git-gui", selectedSession);
            flash("Git GUI");
          }
          break;
        case "f":
          e.preventDefault();
          openAction("finder", selectedSession);
          flash("Finder");
          break;
        case "a":
          if (selectedSession.status === "waiting" && selectedSession.pid && selectedSession.hasPendingToolUse) {
            e.preventDefault();
            onApproveReject?.(selectedSession.id, "approve");
            sendKeystroke(selectedSession.pid, "return");
            flash("Approved", "emerald");
          }
          break;
        case "x":
          if (selectedSession.status === "waiting" && selectedSession.pid && selectedSession.hasPendingToolUse) {
            e.preventDefault();
            onApproveReject?.(selectedSession.id, "reject");
            sendKeystroke(selectedSession.pid, "escape");
            flash("Rejected", "red");
          }
          break;
        case "r":
          e.preventDefault();
          onStartEdit?.(selectedSession.id);
          flash("Rename");
          break;
        case "p":
          if (selectedSession.prUrl) {
            e.preventDefault();
            flash("PR");
            openUrl(selectedSession.prUrl);
          }
          break;
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    orderedSessions,
    selectedSession,
    setSelectedIndex,
    openAction,
    sendKeystroke,
    flash,
    onNewGlobal,
    onNewInRepo,
    onApproveReject,
    onStartEdit,
    onViewModeChange,
    onToggleHideStale,
    staleCount,
    hideStale,
    editorAvailable,
    gitGuiAvailable,
  ]);

  return { selectedIndex, setSelectedIndex, selectedSession, actionFeedback };
}
