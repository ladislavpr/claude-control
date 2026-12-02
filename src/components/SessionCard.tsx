"use client";

import { Fragment, useState } from "react";
import { useSettings } from "@/hooks/useSettings";
import { splitCardPrs } from "@/lib/card-prs";
import { canTakePrompt, isReadyToMerge } from "@/lib/next-actions";
import { ClaudeSession, PrStatus, SessionStatus, SummaryResult } from "@/lib/types";
import { CommitChip } from "./CommitChip";
import { FixPrButton } from "./FixPrButton";
import { GitSummary } from "./GitSummary";
import { MergePrButton } from "./MergePrButton";
import { OutputPreview } from "./OutputPreview";
import { PrStatusBadge, prLabel } from "./PrStatusBadge";
import { QuickActions } from "./QuickActions";
import { QuickReply } from "./QuickReply";
import { SessionSummaryView } from "./SessionSummaryView";
import { StatusBadge } from "./StatusBadge";
import { TaskSummaryView } from "./TaskSummaryView";

type Teardown = "cleanup" | "close";

function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const seconds = Math.floor(diff / 1000);
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

const cardStyles: Record<SessionStatus, { border: string; glow: string; accent: string }> = {
  working: {
    border: "border-emerald-500/20 hover:border-emerald-500/40",
    glow: "glow-green",
    accent: "from-emerald-500/7 to-transparent",
  },
  idle: {
    border: "border-amber-500/15 hover:border-amber-500/30",
    glow: "glow-yellow",
    accent: "from-amber-500/5 to-transparent",
  },
  waiting: {
    border: "border-blue-500/20 hover:border-blue-500/40",
    glow: "glow-blue",
    accent: "from-blue-500/7 to-transparent",
  },
  errored: {
    border: "border-red-500/20 hover:border-red-500/40",
    glow: "glow-red",
    accent: "from-red-500/7 to-transparent",
  },
  finished: {
    border: "border-zinc-700/30 hover:border-zinc-600/50",
    glow: "glow-zinc",
    accent: "from-zinc-500/3 to-transparent",
  },
};

export function SessionCard({
  session,
  targetScreen,
  pulse,
  selected,
  shortcutNumber,
  actionFeedback,
  prs = [],
  isStale,
  onSelect,
  actedOn,
  onApproveReject,
  editing,
  onStartEdit,
  onSaveMeta,
  onCancelEdit,
  summary,
  summarizing,
}: {
  session: ClaudeSession;
  targetScreen?: number | null;
  pulse?: boolean;
  selected?: boolean;
  shortcutNumber?: number;
  actionFeedback?: { label: string; color: string } | null;
  /** The session's PRs whose status is known yet, in the order of session.prUrls. */
  prs?: { url: string; status: PrStatus }[];
  isStale?: boolean;
  onSelect?: () => void;
  actedOn?: { action: "approve" | "reject"; at: number };
  onApproveReject?: (action: "approve" | "reject") => void;
  editing?: boolean;
  onStartEdit?: () => void;
  onSaveMeta?: (updates: { title?: string; description?: string }) => void;
  onCancelEdit?: () => void;
  summary?: SummaryResult;
  summarizing?: boolean;
}) {
  const isSuppressed = !!actedOn;
  const showQuickReply = session.status === "waiting" && session.pid && !isSuppressed;
  const displayStatus = isSuppressed ? (actedOn!.action === "reject" ? "idle" : "working") : session.status;
  const styles = cardStyles[displayStatus];
  // Clean up (worktree sessions) and Close both end the session: each asks first, in a bar over the actions.
  const [teardown, setTeardown] = useState<{ kind: Teardown; phase: "confirm" | "working" | "done" } | null>(null);
  const { cleanupCloseTabs } = useSettings();

  // Suggested next actions (commit, fix or merge a PR) type a prompt: only while the session is idle.
  const canSend = canTakePrompt(session.pid, displayStatus);
  const changesIn = (path: string) => session.uncommitted.find((c) => c.path === path);
  const ownRepoChanges = session.uncommitted.find((c) => !session.otherRepos.some((r) => r.path === c.path));
  // Every open PR gets a badge; older merged or closed ones fold into one chip, until it is clicked.
  const [allPrsShown, setAllPrsShown] = useState(false);
  const split = splitCardPrs(prs);
  const shownPrs = allPrsShown ? prs : split.shown;
  const hiddenPrs = allPrsShown ? [] : split.hidden;

  const canCleanup =
    session.isWorktree && (displayStatus === "idle" || displayStatus === "waiting" || displayStatus === "finished");

  // An orphaned session has its own Kill button, and no terminal tab to close.
  const canClose = !!session.pid && !session.orphaned;
  const closeAsked = teardown?.kind === "close" && teardown.phase === "confirm";
  const teardownText = {
    cleanup: {
      confirm: cleanupCloseTabs ? "Remove worktree, session, and related tabs?" : "Remove worktree and session?",
      working: "Cleaning up...",
      done: "Cleaned up",
    },
    close: {
      confirm:
        displayStatus === "working"
          ? "Still working: end it and close its terminal?"
          : "End the session and close its terminal?",
      working: "Closing...",
      done: "Closed",
    },
  };

  function askTeardown(kind: Teardown) {
    return (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setTeardown({ kind, phase: "confirm" });
      // Unconfirmed, the bar goes away after 4 seconds.
      setTimeout(() => setTeardown((t) => (t?.kind === kind && t.phase === "confirm" ? null : t)), 4000);
    };
  }

  async function confirmTeardown(e: React.MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    if (teardown?.phase !== "confirm") return;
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
      setTeardown(res.ok ? { kind, phase: "done" } : null);
    } catch {
      setTeardown(null);
    }
  }

  function cancelTeardown(e: React.MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    setTeardown(null);
  }

  if (teardown?.phase === "done") {
    return (
      <div className="relative block rounded-xl border border-zinc-800/20 bg-[#0a0a0f]/40 p-5 card-fade-out">
        <div className="flex flex-col items-center justify-center py-8 text-zinc-600">
          <svg
            className="w-8 h-8 mb-2 text-emerald-500/50"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={1.5}
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M9 12.75L11.25 15 15 9.75M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
            />
          </svg>
          <span className="text-sm">{teardownText[teardown.kind].done}</span>
        </div>
      </div>
    );
  }

  return (
    <div className="relative" data-session-card>
      <div
        onClick={onSelect}
        className={`group relative flex flex-col rounded-xl border bg-[#0a0a0f]/80 backdrop-blur-xs p-5 card-hover cursor-pointer transition-opacity duration-200 ${selected ? "ring-2 ring-blue-400 border-blue-400/50 shadow-[0_0_30px_rgba(96,165,250,0.25),0_0_60px_rgba(96,165,250,0.10)] scale-[1.02]" : styles.border} ${!selected && !isStale ? styles.glow : ""} ${pulse ? "attention-pulse" : ""} ${teardown?.phase === "working" ? "opacity-50 pointer-events-none" : ""} ${isStale && !selected ? "opacity-60 hover:opacity-100" : ""}`}
      >
        {/* Gradient accent at top */}
        <div
          className={`absolute inset-x-0 top-0 h-24 rounded-t-xl bg-linear-to-b ${selected ? "from-blue-500/12 to-transparent" : styles.accent} pointer-events-none transition-colors duration-150`}
        />

        {/* Action feedback flash */}
        {actionFeedback && (
          <div className="absolute inset-0 z-10 flex items-center justify-center rounded-xl bg-black/60 backdrop-blur-xs action-flash pointer-events-none">
            <span
              className={`text-sm font-semibold px-3 py-1.5 rounded-lg ${
                actionFeedback.color === "emerald"
                  ? "text-emerald-300 bg-emerald-500/20"
                  : actionFeedback.color === "red"
                    ? "text-red-300 bg-red-500/20"
                    : "text-blue-300 bg-blue-500/20"
              }`}
            >
              {actionFeedback.label}
            </span>
          </div>
        )}

        <div className="relative flex flex-col">
          {/* Header */}
          <div className="flex items-start justify-between mb-3">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                {shortcutNumber !== undefined && (
                  <span
                    className={`shrink-0 flex items-center justify-center rounded-sm font-bold font-(family-name:--font-geist-mono) transition-all duration-150 ${selected ? "w-6 h-6 text-[11px] bg-blue-500 text-white shadow-[0_0_12px_rgba(96,165,250,0.5)]" : "w-5 h-5 text-[10px] bg-white/4 border border-white/6 text-zinc-600"}`}
                  >
                    {shortcutNumber}
                  </span>
                )}
                <h3 className="font-semibold text-[15px] text-zinc-100 truncate group-hover:text-white transition-colors">
                  {session.isWorktree && session.parentRepo
                    ? session.parentRepo.split("/").filter(Boolean).pop() || session.repoName
                    : session.repoName || "Unknown"}
                </h3>
                {session.isWorktree && (
                  <span className="shrink-0 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wider rounded-sm bg-violet-500/10 border border-violet-500/20 text-violet-400">
                    worktree
                  </span>
                )}
              </div>
              <p className="text-[11px] text-zinc-600 truncate font-(family-name:--font-geist-mono) mt-0.5">
                {session.workingDirectory.replace(/.*\/([^/]+\/[^/]+)$/, "$1")}
              </p>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <StatusBadge status={displayStatus} orphaned={session.orphaned} stale={isStale} />
              {canClose && teardown?.phase !== "working" && (
                // Asks in place: the first click turns it into "Close?", the second closes.
                <button
                  onClick={closeAsked ? confirmTeardown : askTeardown("close")}
                  className={`has-tooltip inline-flex items-center justify-center gap-1 h-[22px] rounded-full text-[10px] font-semibold uppercase tracking-wider transition-all duration-150 ${
                    closeAsked
                      ? "px-2.5 text-red-300 bg-red-500/15 hover:bg-red-500/25"
                      : "w-[22px] text-zinc-600 bg-white/4 hover:text-red-300 hover:bg-red-500/12"
                  }`}
                  data-tip={
                    closeAsked
                      ? `${teardownText.close.confirm} Click again to close.`
                      : "Close the session and its terminal"
                  }
                >
                  <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                  </svg>
                  {closeAsked && "Close?"}
                </button>
              )}
            </div>
          </div>

          {/* Git info + PR status */}
          {(session.git || prs.length > 0) && (
            <div className="mb-3 flex items-center gap-2 flex-wrap">
              {session.git && (
                <GitSummary git={session.git} changes={ownRepoChanges} pid={session.pid} canSend={canSend} />
              )}
              {shownPrs.map(({ url, status }) => (
                <Fragment key={url}>
                  <PrStatusBadge pr={status} label={prLabel(url)} />
                  {isReadyToMerge(status) && (
                    <MergePrButton status={status} label={prLabel(url)} pid={session.pid} canSend={canSend} />
                  )}
                </Fragment>
              ))}
              {hiddenPrs.length > 0 && (
                <button
                  type="button"
                  onClick={(e) => {
                    // The chip sits on the card: the click must not also (de)select it.
                    e.stopPropagation();
                    setAllPrsShown(true);
                  }}
                  className="has-tooltip px-1.5 py-1 rounded-md border border-white/8 bg-white/3 text-[10px] text-zinc-500 font-mono cursor-pointer hover:text-zinc-300 hover:bg-white/6 transition"
                  data-tip={`${hiddenPrs
                    .map(({ url, status }) => `${prLabel(url)} ${status.state === "MERGED" ? "merged" : "closed"}`)
                    .join(" · ")} · click to show them`}
                >
                  +{hiddenPrs.length} {hiddenPrs.every((p) => p.status.state === "MERGED") ? "merged" : "more"}
                </button>
              )}
              <FixPrButton prs={prs} pid={session.pid} canSend={canSend} />
            </div>
          )}

          {/* Other repos the session changed (its PRs may be there, not in this card's repo) */}
          {session.otherRepos.length > 0 && (
            <div className="mb-3 flex items-center gap-1.5 flex-wrap text-[10px] font-(family-name:--font-geist-mono)">
              <span className="text-zinc-600">also in</span>
              {session.otherRepos.map((repo) => (
                <CommitChip
                  key={repo.path}
                  changes={changesIn(repo.path)}
                  pid={session.pid}
                  canSend={canSend}
                  tipPrefix={repo.path}
                  layout="px-1.5 py-0.5 rounded-sm border"
                  neutral="bg-white/4 border-white/6 text-zinc-400"
                >
                  {repo.name}
                  {repo.branch && <span className="text-zinc-600"> · {repo.branch}</span>}
                </CommitChip>
              ))}
            </div>
          )}

          {/* Divider */}
          <div className="h-px bg-white/4 mb-3" />

          {/* Task summary or output preview */}
          <div className="mb-4 min-h-12 flex-1">
            {editing ? (
              <TaskSummaryView
                task={
                  session.taskSummary ?? {
                    title: "",
                    description: null,
                    source: "user",
                    ticketId: null,
                    ticketUrl: null,
                  }
                }
                editing
                selected={selected ?? false}
                onSave={onSaveMeta}
                onCancel={onCancelEdit}
              />
            ) : session.taskSummary ? (
              <TaskSummaryView task={session.taskSummary} onStartEdit={onStartEdit} selected={selected ?? false} />
            ) : (
              <OutputPreview preview={session.preview} status={session.status} />
            )}
          </div>

          <SessionSummaryView summary={summary} loading={summarizing} lastActivity={session.lastActivity} />

          {/* Quick reply for waiting sessions */}
          {showQuickReply && (
            <QuickReply
              pid={session.pid!}
              path={session.workingDirectory}
              lastAssistantText={session.preview.lastAssistantText}
              lastTools={session.preview.lastTools}
              hasPendingToolUse={session.hasPendingToolUse}
              onActed={(action) => {
                if (action !== "reply") onApproveReject?.(action);
              }}
            />
          )}

          {/* Time ago */}
          <div className="mb-3 mt-3">
            <span className="text-[11px] text-zinc-600 font-(family-name:--font-geist-mono)">
              {timeAgo(session.lastActivity)}
            </span>
          </div>

          {/* Confirmation bar — slides in over the actions */}
          {teardown?.phase === "confirm" && teardown.kind === "cleanup" ? (
            <div className="flex items-center gap-2 cleanup-slide-in">
              <span className="text-xs text-zinc-400 flex-1">{teardownText[teardown.kind].confirm}</span>
              <button
                onClick={cancelTeardown}
                className="px-3 py-1.5 rounded-lg text-xs text-zinc-500 hover:text-zinc-300 bg-white/4 hover:bg-white/8 border border-white/7 transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={confirmTeardown}
                className="px-3 py-1.5 rounded-lg text-xs font-medium text-red-400 hover:text-red-300 bg-red-500/8 hover:bg-red-500/18 border border-red-500/15 hover:border-red-500/30 transition-colors"
              >
                Confirm
              </button>
            </div>
          ) : teardown?.phase === "working" ? (
            <div className="flex items-center justify-center gap-2 h-8">
              <span className="w-3.5 h-3.5 rounded-full border-2 border-zinc-700 border-t-zinc-400 animate-spin" />
              <span className="text-xs text-zinc-500">{teardownText[teardown.kind].working}</span>
            </div>
          ) : (
            /* Actions — full width */
            <QuickActions
              path={session.workingDirectory}
              pid={session.pid}
              targetScreen={targetScreen}
              status={displayStatus}
              unsubmittedBranches={session.unsubmittedBranches}
              orphaned={session.orphaned}
              tmuxSession={session.tmuxSession}
              onCleanup={canCleanup ? askTeardown("cleanup") : undefined}
            />
          )}
        </div>
      </div>
    </div>
  );
}
