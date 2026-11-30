import type { PrStatus, RepoChanges } from "./types";

/**
 * Suggested next actions for a session (experimental): prompts the user can send it with one
 * click. Every prompt is a single line, because it is typed into the session's terminal.
 */

/** Files named in a commit prompt or tooltip; the rest are counted. */
const MAX_LISTED_FILES = 15;

/** A session takes a prompt only while it waits for the user. */
export function canTakePrompt(pid: number | null | undefined, status: string | undefined): boolean {
  return !!pid && (status === "idle" || status === "waiting");
}

function listFiles(files: string[], max = MAX_LISTED_FILES): string {
  const shown = files.slice(0, max).join(", ");
  return files.length > max ? `${shown} and ${files.length - max} more` : shown;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Asks the session to commit the files it edited in a repo, and nothing else there. */
export function commitPrompt(changes: RepoChanges): string {
  return (
    `Commit your uncommitted changes in ${changes.path}: ${listFiles(changes.ownFiles)}.` +
    (changes.otherFiles > 0 ? " Leave the other uncommitted files there alone: you did not edit them." : "")
  );
}

/** What a repo's uncommitted changes are, and what a click does about them. */
export function changesTip(changes: RepoChanges, canSend: boolean): string {
  const own = changes.ownFiles.length;
  const parts: string[] = [];
  if (own > 0) {
    parts.push(`${plural(own, "uncommitted file")} this session edited: ${listFiles(changes.ownFiles, 5)}`);
    parts.push(canSend ? "click to ask it to commit them" : "commit available when the session is idle");
  }
  if (changes.otherFiles > 0) {
    parts.push(`${plural(changes.otherFiles, "other uncommitted file")} this session did not edit`);
  }
  return parts.join(" · ");
}

/** One thing to fix on an open pull request. */
export interface PrFixItem {
  /** Unique per PR and kind, e.g. "https://…/pull/1#checks". */
  id: string;
  url: string;
  /** "repo#123". */
  label: string;
  /** The task, phrased to follow the PR's label in a prompt. */
  task: string;
  /** Failing checks and conflicts block a merge; the rest only need attention. */
  blocking: boolean;
}

/** What the session's open pull requests need: failing checks, review comments, base updates. */
export function prFixItems(prs: { url: string; label: string; status: PrStatus }[]): PrFixItem[] {
  const items: PrFixItem[] = [];
  for (const { url, label, status } of prs) {
    if (status.state !== "OPEN") continue;
    const add = (kind: string, task: string, blocking: boolean) =>
      items.push({ id: `${url}#${kind}`, url, label, task, blocking });

    // In the order to do them: the base first (it changes what the checks run on).
    if (status.mergeable === "CONFLICTING") {
      add("base", "merge its base branch in and resolve the conflicts", true);
    } else if (status.mergeStateStatus === "BEHIND") {
      add("base", "update it from its base branch", false);
    }
    if (status.checks === "failing") {
      const failing = status.checksDetail?.failing;
      add("checks", `fix the ${failing ? plural(failing, "failing check") : "failing checks"}`, true);
    }
    if (status.unresolvedThreads > 0) {
      add("review", `address the ${plural(status.unresolvedThreads, "unresolved review thread")}`, false);
    } else if (status.reviewDecision === "CHANGES_REQUESTED") {
      add("review", "address the requested changes", false);
    }
  }
  return items;
}

/** One prompt for the chosen fixes, grouped by pull request. */
export function fixPrPrompt(items: PrFixItem[]): string {
  const byPr = new Map<string, PrFixItem[]>();
  for (const item of items) byPr.set(item.url, [...(byPr.get(item.url) ?? []), item]);
  const parts = [...byPr].map(([url, prItems]) => `${url}: ${prItems.map((i) => i.task).join(", then ")}.`);
  return `Please work on ${byPr.size === 1 ? "this pull request" : "these pull requests"}. ${parts.join(" ")} Push when done.`;
}
