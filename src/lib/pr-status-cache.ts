import type { PrStatus } from "./types";

/** A status read from GitHub, with when, and the latest activity of its sessions then. */
export interface CachedPrStatus {
  data: PrStatus;
  ts: number;
  activity: number;
}

/** An open PR at rest (checks done, nothing queued) is read again this often. */
export const OPEN_TTL_MS = 30_000;
/** An open PR on the move (checks running, queued, auto-merge, merge state being computed). */
export const MOVING_TTL_MS = 15_000;
/** A merged or closed PR rarely changes again. */
export const DONE_TTL_MS = 10 * 60_000;
/** A session that worked since its PR was read (e.g. pushed) has it read again, at most this often. */
export const ACTIVITY_REFRESH_MS = 10_000;
/** A status older than its TTL still stands in while GitHub cannot be read, for this long. */
export const KEEP_MS = 60 * 60_000;

function ttlOf(status: PrStatus): number {
  if (status.state !== "OPEN") return DONE_TTL_MS;
  const moving =
    status.checks === "pending" || status.inMergeQueue || status.autoMerge || status.mergeStateStatus === "UNKNOWN";
  return moving ? MOVING_TTL_MS : OPEN_TTL_MS;
}

/**
 * Whether a cached status still stands. `activity` is the latest activity of the sessions that
 * list the PR (epoch ms): one that is newer than at the read says the session may have changed
 * the PR (a push, a comment), so an open PR's status is read again.
 */
export function isFresh(entry: CachedPrStatus, now: number, activity = 0): boolean {
  const age = now - entry.ts;
  if (age >= ttlOf(entry.data)) return false;
  return !(entry.data.state === "OPEN" && activity > entry.activity && age >= ACTIVITY_REFRESH_MS);
}
