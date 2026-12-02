import { describe, expect, it } from "vitest";
import {
  ACTIVITY_REFRESH_MS,
  type CachedPrStatus,
  DONE_TTL_MS,
  isFresh,
  MOVING_TTL_MS,
  OPEN_TTL_MS,
} from "./pr-status-cache";
import type { PrStatus } from "./types";

const READ_AT = 1_000_000;
const entry = (overrides: Partial<PrStatus> = {}, activity = 500): CachedPrStatus => ({
  data: {
    url: "https://github.com/acme/a/pull/1",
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
    ...overrides,
  },
  ts: READ_AT,
  activity,
});
const after = (ms: number) => READ_AT + ms;

describe("isFresh", () => {
  it("keeps an open PR at rest for its TTL", () => {
    expect(isFresh(entry(), after(OPEN_TTL_MS - 1))).toBe(true);
    expect(isFresh(entry(), after(OPEN_TTL_MS))).toBe(false);
  });

  it("reads an open PR on the move sooner", () => {
    for (const moving of [
      { checks: "pending" },
      { inMergeQueue: true },
      { autoMerge: true },
      { mergeStateStatus: "UNKNOWN" },
    ] as Partial<PrStatus>[]) {
      expect(isFresh(entry(moving), after(MOVING_TTL_MS - 1))).toBe(true);
      expect(isFresh(entry(moving), after(MOVING_TTL_MS))).toBe(false);
    }
  });

  it("keeps a merged or closed PR for long", () => {
    expect(isFresh(entry({ state: "MERGED" }), after(DONE_TTL_MS - 1))).toBe(true);
    expect(isFresh(entry({ state: "CLOSED" }), after(DONE_TTL_MS))).toBe(false);
  });

  it("reads an open PR again once its session worked since, but not right after a read", () => {
    expect(isFresh(entry({}, 500), after(ACTIVITY_REFRESH_MS), 600)).toBe(false);
    expect(isFresh(entry({}, 500), after(ACTIVITY_REFRESH_MS - 1), 600)).toBe(true);
    expect(isFresh(entry({}, 500), after(ACTIVITY_REFRESH_MS), 500)).toBe(true);
  });

  it("ignores session activity for a merged PR", () => {
    expect(isFresh(entry({ state: "MERGED" }, 500), after(ACTIVITY_REFRESH_MS), 600)).toBe(true);
  });
});
