import useSWR from "swr";
import { ClaudeSession, PrStatus } from "@/lib/types";

/** Each poll reads every open PR again, in one GraphQL query (see pr-status-cache). */
const PR_POLL_MS = 15_000;

async function fetchPrStatuses(prUrls: string[]): Promise<Record<string, PrStatus | null>> {
  const res = await fetch("/api/pr-status", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prUrls }),
  });
  // Throwing keeps the statuses SWR has: a failed request must not blank every badge.
  if (!res.ok) throw new Error(`PR status request failed: ${res.status}`);
  const data = await res.json();
  return data.statuses ?? {};
}

export function usePrStatus(sessions: ClaudeSession[]) {
  // Every PR of every session, once; sorted, so the key changes only when the set does.
  const prUrls = [...new Set(sessions.flatMap((s) => s.prUrls))].sort();

  const { data } = useSWR<Record<string, PrStatus | null>>(
    prUrls.length > 0 ? `pr-status:${prUrls.join(",")}` : null,
    () => fetchPrStatuses(prUrls),
    // Back in the app, the user looks at the cards: refresh them (the server cache bounds the cost).
    // A new PR set keeps showing the known statuses until the new ones arrive.
    { refreshInterval: PR_POLL_MS, revalidateOnFocus: true, keepPreviousData: true },
  );

  return data ?? {};
}
