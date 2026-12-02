import type { PrStatus, RepoChanges } from "./types";

/**
 * Suggested next actions for a session (experimental): prompts the user can send it with one
 * click. Every prompt is a single line, because it is typed into the session's terminal.
 */

/**
 * The `/rename` that gives a session a new title in Claude Code (its terminal tab title too), or
 * null for no title. On one line, since it is typed in: line breaks and runs of spaces become one.
 */
export function renameCommand(title: string | undefined): string | null {
  const clean = title?.replace(/\s+/g, " ").trim();
  return clean ? `/rename ${clean}` : null;
}

/** Files named in a tooltip; the rest are counted. (A prompt names them all.) */
const MAX_TIP_FILES = 5;

/**
 * A session takes a prompt only while idle at its input. "waiting" means a permission or
 * question prompt is on screen: typed text and its Enter would answer that prompt instead.
 */
export function canTakePrompt(pid: number | null | undefined, status: string | undefined): boolean {
  return !!pid && status === "idle";
}

function listFiles(files: string[], max = Infinity): string {
  const shown = files.slice(0, max).join(", ");
  return files.length > max ? `${shown} and ${files.length - max} more` : shown;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * Asks the session to commit the files it edited in a repo. Other changes there may be another
 * session's work in the same checkout, or files the session's own commands generated (a lockfile):
 * it decides which are its own, and leaves the rest alone.
 */
export function commitPrompt(changes: RepoChanges): string {
  const where = changes.branch ? `${changes.path} (branch ${changes.branch})` : changes.path;
  return (
    `Commit your uncommitted changes in ${where}: ${listFiles(changes.ownFiles)}.` +
    (changes.otherFiles > 0
      ? " Other uncommitted changes there may belong to other sessions: leave them alone, except files your own commands generated for these changes (such as a lockfile)."
      : "")
  );
}

/** What a repo's uncommitted changes are, and what a click does about them. */
export function changesTip(changes: RepoChanges, canSend: boolean): string {
  const own = changes.ownFiles.length;
  const parts: string[] = [];
  if (own > 0) {
    parts.push(`${plural(own, "uncommitted file")} this session edited: ${listFiles(changes.ownFiles, MAX_TIP_FILES)}`);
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
    // A push would drop a queued PR from the merge queue (one the queue rejects leaves it), and a
    // stale status may ask for fixes already made.
    if (status.state !== "OPEN" || status.inMergeQueue || status.staleFrom !== undefined) continue;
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

/**
 * Whether a PR looks ready to merge. GitHub's merge state CLEAN (or HAS_HOOKS, the same with merge
 * hooks) only says nothing *required* blocks it: on a branch without protection that holds with
 * failing checks or changes requested. So it also needs no failing or pending checks, no review
 * asking for changes or still required, no unresolved threads, no auto-merge set and no place in
 * the merge queue, from a status read just now (a stale one may be out of date).
 * UNSTABLE (optional checks failing), blocked, behind, draft and unknown states are not ready.
 */
export function isReadyToMerge(status: PrStatus): boolean {
  return (
    status.state === "OPEN" &&
    status.staleFrom === undefined &&
    (status.mergeStateStatus === "CLEAN" || status.mergeStateStatus === "HAS_HOOKS") &&
    status.checks !== "failing" &&
    status.checks !== "pending" &&
    status.reviewDecision !== "CHANGES_REQUESTED" &&
    status.reviewDecision !== "REVIEW_REQUIRED" &&
    status.unresolvedThreads === 0 &&
    !status.autoMerge &&
    !status.inMergeQueue &&
    !status.draft
  );
}

/**
 * Asks the session to merge a pull request that looked ready. The status may be a minute old, so
 * the merge is tied to the head commit that was seen (a later push makes it fail), and the session
 * must not bypass branch protection when GitHub refuses.
 */
export function mergePrPrompt(status: Pick<PrStatus, "url" | "headOid">): string {
  const head = status.headOid
    ? ` only if its head is still ${status.headOid} (gh pr merge --match-head-commit ${status.headOid})`
    : "";
  return (
    `Merge the pull request ${status.url}${head}: GitHub reported no merge blockers.` +
    " Do not bypass branch protection (no --admin); if GitHub refuses, tell me why."
  );
}

/** One prompt for the chosen fixes, grouped by pull request. */
export function fixPrPrompt(items: PrFixItem[]): string {
  const byPr = new Map<string, PrFixItem[]>();
  for (const item of items) byPr.set(item.url, [...(byPr.get(item.url) ?? []), item]);
  const parts = [...byPr].map(([url, prItems]) => `${url}: ${prItems.map((i) => i.task).join(", then ")}.`);
  return `Please work on ${byPr.size === 1 ? "this pull request" : "these pull requests"}. ${parts.join(" ")} Push when done.`;
}
