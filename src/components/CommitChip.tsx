"use client";

import type { ReactNode } from "react";
import { usePromptSender } from "@/hooks/usePromptSender";
import { changesTip, commitPrompt } from "@/lib/next-actions";
import type { RepoChanges } from "@/lib/types";

/**
 * A chip for a repo or its changes. When the repo has uncommitted files the session edited, it
 * turns amber and a click asks the session to commit them (an experimental next action).
 * `layout` holds the chip's shape and `neutral` its colours when there is nothing to commit.
 */
export function CommitChip({
  changes,
  pid,
  canSend,
  tipPrefix,
  layout,
  neutral,
  children,
}: {
  changes?: RepoChanges;
  pid?: number | null;
  canSend: boolean;
  /** Shown before the changes in the tooltip (e.g. the repo's path). */
  tipPrefix?: string;
  layout: string;
  neutral: string;
  children: ReactNode;
}) {
  const { state, send } = usePromptSender(pid, canSend);
  const tip = [
    tipPrefix,
    state === "sent"
      ? "Commit prompt sent"
      : state === "failed"
        ? "Commit prompt failed: see the console"
        : changes && changesTip(changes, canSend),
  ]
    .filter(Boolean)
    .join(" · ");

  if (!changes || changes.ownFiles.length === 0) {
    return (
      <span className={`${tip ? "has-tooltip" : ""} ${layout} ${neutral}`} data-tip={tip || undefined}>
        {children}
      </span>
    );
  }

  const commit = (e: React.MouseEvent<HTMLButtonElement>) => {
    // The chip sits on the card: the click must not also (de)select it.
    e.stopPropagation();
    e.currentTarget.blur();
    send(commitPrompt(changes));
  };

  return (
    <button
      type="button"
      onClick={commit}
      data-tip={tip}
      className={`has-tooltip ${layout} bg-amber-500/10 border-amber-500/30 text-amber-300 transition ${
        canSend ? "cursor-pointer hover:ring-1 hover:ring-amber-400/40" : "cursor-default"
      }`}
    >
      {children}
    </button>
  );
}
