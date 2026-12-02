import type { PrRead } from "./github-prs";
import type { PrStatus } from "./types";

/**
 * An open or closed PR (a closed one can be reopened) is read again after this. The cards poll
 * every 15 s, so each poll reads them again: one GraphQL query for all of them.
 */
export const LIVE_TTL_MS = 10_000;
/** A merged PR no longer changes what the card shows. */
export const MERGED_TTL_MS = 10 * 60_000;
/** After a failed read, a PR is not tried again for this long. */
export const RETRY_AFTER_MS = 60_000;
/** A status that could not be refreshed still stands in, marked stale, for this long. */
export const MAX_STALE_MS = 60 * 60_000;
/**
 * GraphQL points left for the sessions' own `gh` work (opening and merging PRs): below this, PRs
 * are not read until the hourly budget refills.
 */
export const RATE_RESERVE = 1000;

const ttlOf = (status: PrStatus) => (status.state === "MERGED" ? MERGED_TTL_MS : LIVE_TTL_MS);

/**
 * PR statuses read from GitHub, each read at most once at a time (overlapping requests share it)
 * and again only once out of date. A status that could not be refreshed (GitHub failed, or the
 * rate limit runs low) comes back with `staleFrom`, so nothing acts on it as if it were current.
 */
export function createPrStatusCache(read: (urls: string[]) => Promise<PrRead>, clock: () => number = Date.now) {
  const cache = new Map<string, { data: PrStatus; ts: number }>();
  const failedAt = new Map<string, number>();
  const inflight = new Map<string, Promise<void>>();
  let pausedUntil = 0;

  const isFresh = (url: string, now: number) => {
    const entry = cache.get(url);
    return !!entry && now - entry.ts < ttlOf(entry.data);
  };
  const mayRead = (url: string, now: number) =>
    now >= pausedUntil &&
    !inflight.has(url) &&
    !isFresh(url, now) &&
    now - (failedAt.get(url) ?? -Infinity) >= RETRY_AFTER_MS;

  function startRead(urls: string[]): void {
    const done = read(urls)
      .catch((): PrRead => ({ statuses: new Map(), rateLimit: null }))
      .then(({ statuses, rateLimit }) => {
        const at = clock();
        for (const url of urls) {
          const status = statuses.get(url);
          if (status) {
            cache.set(url, { data: status, ts: at });
            failedAt.delete(url);
          } else {
            failedAt.set(url, at);
          }
        }
        if (rateLimit && rateLimit.remaining < RATE_RESERVE) pausedUntil = rateLimit.resetAt;
      })
      .finally(() => {
        for (const url of urls) inflight.delete(url);
      });
    for (const url of urls) inflight.set(url, done);
  }

  function view(url: string, now: number): PrStatus | null {
    const entry = cache.get(url);
    if (!entry || now - entry.ts > MAX_STALE_MS) return null;
    return isFresh(url, now) ? entry.data : { ...entry.data, staleFrom: entry.ts };
  }

  /** The statuses of the given PRs, reading the ones out of date first. */
  async function get(urls: string[]): Promise<Record<string, PrStatus | null>> {
    const now = clock();
    for (const [url, entry] of cache) if (now - entry.ts > MAX_STALE_MS) cache.delete(url);
    const toRead = urls.filter((url) => mayRead(url, now));
    if (toRead.length > 0) startRead(toRead);
    await Promise.all(new Set(urls.flatMap((url) => inflight.get(url) ?? [])));
    // Judged as of the request: one read during it is newer, so current; one that only expired
    // while waiting for another read is not stale.
    return Object.fromEntries(urls.map((url) => [url, view(url, now)]));
  }

  return { get };
}
