import useSWR from "swr";
import { ClaudeSession, PrStatus } from "@/lib/types";

/** The server re-reads a PR from GitHub only when its cached status is out of date (see pr-status-cache). */
const PR_POLL_MS = 15_000;

/**
 * Every PR of every session, once each, with a directory to run `gh` in and the latest activity
 * of the sessions listing it that stopped working: one that worked since the PR was read may have
 * pushed to it. A working session's activity changes every few seconds, so it counts only once
 * the session stops: one more read per turn, not one per poll.
 */
function prsOf(sessions: ClaudeSession[]): { url: string; cwd: string; activity: number }[] {
  const prs = new Map<string, { cwd: string; activity: number }>();
  for (const s of sessions) {
    const activity = s.status === "working" ? 0 : Date.parse(s.lastActivity) || 0;
    for (const url of s.prUrls) {
      const pr = prs.get(url);
      if (!pr) prs.set(url, { cwd: s.workingDirectory, activity });
      else pr.activity = Math.max(pr.activity, activity);
    }
  }
  return [...prs].map(([url, pr]) => ({ url, ...pr }));
}

async function fetchPrStatuses(sessions: ClaudeSession[]): Promise<Record<string, PrStatus | null>> {
  const prs = prsOf(sessions);
  if (prs.length === 0) return {};

  const res = await fetch("/api/pr-status", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      prUrls: prs.map((pr) => pr.url),
      cwds: prs.map((pr) => pr.cwd),
      activity: prs.map((pr) => pr.activity),
    }),
  });

  if (!res.ok) return {};
  const data = await res.json();
  return data.statuses ?? {};
}

export function usePrStatus(sessions: ClaudeSession[]) {
  // Build a stable key from the set of PR URLs so SWR re-fetches when PRs change
  const prUrls = prsOf(sessions)
    .map((pr) => pr.url)
    .sort()
    .join(",");

  const { data } = useSWR<Record<string, PrStatus | null>>(
    prUrls ? `pr-status:${prUrls}` : null,
    () => fetchPrStatuses(sessions),
    // Back in the app, the user looks at the cards: refresh them (the server cache bounds the cost).
    { refreshInterval: PR_POLL_MS, revalidateOnFocus: true },
  );

  return data ?? {};
}
