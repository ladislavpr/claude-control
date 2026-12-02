import { describe, expect, it, vi } from "vitest";
import type { PrRead } from "./github-prs";
import {
  createPrStatusCache,
  LIVE_TTL_MS,
  MAX_STALE_MS,
  MERGED_TTL_MS,
  RATE_RESERVE,
  RETRY_AFTER_MS,
} from "./pr-status-cache";
import type { PrStatus } from "./types";

const A = "https://github.com/acme/a/pull/1";
const B = "https://github.com/acme/b/pull/2";

const status = (url: string, overrides: Partial<PrStatus> = {}): PrStatus => ({
  url,
  state: "OPEN",
  checks: "passing",
  reviewDecision: null,
  mergeable: "MERGEABLE",
  mergeStateStatus: "CLEAN",
  unresolvedThreads: 0,
  commentCount: 0,
  headOid: "abc",
  autoMerge: false,
  inMergeQueue: false,
  draft: false,
  ...overrides,
});

/** A cache over a fake GitHub that answers with `answer(url)` (null: that PR failed). */
function setup(answer: (url: string) => PrStatus | null = (url) => status(url), rateLimit: PrRead["rateLimit"] = null) {
  let now = 1_000_000;
  const read = vi.fn(
    async (urls: string[]): Promise<PrRead> => ({
      statuses: new Map(urls.map((url) => [url, answer(url)])),
      rateLimit,
    }),
  );
  const cache = createPrStatusCache(read, () => now);
  return { cache, read, advance: (ms: number) => (now += ms) };
}

describe("createPrStatusCache", () => {
  it("reads all out-of-date PRs in one call, and not again while current", async () => {
    const { cache, read, advance } = setup();

    expect(await cache.get([A, B])).toEqual({ [A]: status(A), [B]: status(B) });
    advance(LIVE_TTL_MS - 1);
    await cache.get([A, B]);

    expect(read.mock.calls).toEqual([[[A, B]]]);
  });

  it("reads an open PR again once out of date, a merged one much later", async () => {
    const { cache, read, advance } = setup((url) => status(url, url === B ? { state: "MERGED" } : {}));
    await cache.get([A, B]);

    advance(LIVE_TTL_MS);
    await cache.get([A, B]);
    advance(MERGED_TTL_MS);
    await cache.get([A, B]);

    expect(read.mock.calls).toEqual([[[A, B]], [[A]], [[A, B]]]);
  });

  it("shares a read in flight between overlapping requests", async () => {
    const { cache, read } = setup();

    const [first, second] = await Promise.all([cache.get([A]), cache.get([A, B])]);

    expect(read.mock.calls).toEqual([[[A]], [[B]]]);
    expect(first[A]).toEqual(status(A));
    expect(second[A]).toEqual(status(A));
  });

  it("marks a status GitHub could not refresh as stale, and waits before trying again", async () => {
    let failing = false;
    const { cache, read, advance } = setup((url) => (failing ? null : status(url)));
    await cache.get([A]);
    failing = true;

    advance(LIVE_TTL_MS);
    expect((await cache.get([A]))[A]).toEqual({ ...status(A), staleFrom: 1_000_000 });
    advance(RETRY_AFTER_MS - 1);
    expect((await cache.get([A]))[A]?.staleFrom).toBe(1_000_000);
    expect(read).toHaveBeenCalledTimes(2);

    failing = false;
    advance(1);
    expect((await cache.get([A]))[A]).toEqual(status(A));
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("drops a status too old to stand in, and has none for a PR never read", async () => {
    let failing = false;
    const { cache, advance } = setup((url) => (failing ? null : status(url)));
    await cache.get([A]);
    failing = true;

    advance(MAX_STALE_MS + 1);

    expect(await cache.get([A, B])).toEqual({ [A]: null, [B]: null });
  });

  it("treats a read that throws as failed for every PR in it", async () => {
    const read = vi.fn().mockRejectedValue(new Error("gh missing"));
    const cache = createPrStatusCache(read, () => 0);

    expect(await cache.get([A])).toEqual({ [A]: null });
  });

  it("stops reading until the hourly budget refills when the rate limit runs low", async () => {
    const resetAt = 1_000_000 + 30 * 60_000;
    const { cache, read, advance } = setup(undefined, { remaining: RATE_RESERVE - 1, resetAt });
    await cache.get([A]);

    advance(LIVE_TTL_MS);
    expect((await cache.get([A]))[A]?.staleFrom).toBe(1_000_000);
    expect(read).toHaveBeenCalledTimes(1);

    advance(resetAt - 1_000_000);
    await cache.get([A]);
    expect(read).toHaveBeenCalledTimes(2);
  });
});
