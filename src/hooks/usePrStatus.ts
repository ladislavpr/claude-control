import useSWR from "swr";
import { ClaudeSession, PrStatus } from "@/lib/types";

const PR_POLL_MS = 30_000;

/** Every PR of every session, once each, with a directory to run `gh` in. */
function prsOf(sessions: ClaudeSession[]): { url: string; cwd: string }[] {
  const prs = new Map<string, string>();
  for (const s of sessions) {
    for (const url of s.prUrls) if (!prs.has(url)) prs.set(url, s.workingDirectory);
  }
  return [...prs].map(([url, cwd]) => ({ url, cwd }));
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
    { refreshInterval: PR_POLL_MS, revalidateOnFocus: false },
  );

  return data ?? {};
}
