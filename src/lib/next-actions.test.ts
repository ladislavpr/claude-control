import { describe, expect, it } from "vitest";
import { canTakePrompt, changesTip, commitPrompt, fixPrPrompt, prFixItems } from "./next-actions";
import type { PrStatus, RepoChanges } from "./types";

const changes = (ownFiles: string[], otherFiles = 0): RepoChanges => ({
  path: "/repos/a",
  name: "a",
  branch: "feature",
  ownFiles,
  otherFiles,
});

const pr = (overrides: Partial<PrStatus> = {}): PrStatus => ({
  url: "https://github.com/acme/a/pull/1",
  state: "OPEN",
  checks: "passing",
  reviewDecision: "REVIEW_REQUIRED",
  mergeable: "MERGEABLE",
  mergeStateStatus: "CLEAN",
  unresolvedThreads: 0,
  commentCount: 0,
  ...overrides,
});
const items = (...statuses: PrStatus[]) =>
  prFixItems(statuses.map((status) => ({ url: status.url, label: status.url.slice(-6), status })));

describe("canTakePrompt", () => {
  it("is true only for a live session that waits for the user", () => {
    expect(canTakePrompt(1, "idle")).toBe(true);
    expect(canTakePrompt(1, "waiting")).toBe(true);
    expect(canTakePrompt(1, "working")).toBe(false);
    expect(canTakePrompt(null, "idle")).toBe(false);
  });
});

describe("commitPrompt", () => {
  it("names the session's files and keeps it off the others", () => {
    expect(commitPrompt(changes(["src/x.ts", "README.md"]))).toBe(
      "Commit your uncommitted changes in /repos/a: src/x.ts, README.md.",
    );
    expect(commitPrompt(changes(["x.ts"], 2))).toBe(
      "Commit your uncommitted changes in /repos/a: x.ts. Leave the other uncommitted files there alone: you did not edit them.",
    );
  });

  it("lists at most 15 files, counting the rest", () => {
    const files = Array.from({ length: 17 }, (_, i) => `f${i}.ts`);
    expect(commitPrompt(changes(files))).toMatch(/f14\.ts and 2 more\.$/);
  });
});

describe("changesTip", () => {
  it("says what a click does, or when it will work", () => {
    expect(changesTip(changes(["x.ts"], 3), true)).toBe(
      "1 uncommitted file this session edited: x.ts · click to ask it to commit them · 3 other uncommitted files this session did not edit",
    );
    expect(changesTip(changes(["x.ts", "y.ts"]), false)).toBe(
      "2 uncommitted files this session edited: x.ts, y.ts · commit available when the session is idle",
    );
    expect(changesTip(changes([], 1), true)).toBe("1 other uncommitted file this session did not edit");
  });
});

describe("prFixItems", () => {
  it("lists nothing for a healthy, merged or closed PR", () => {
    expect(
      items(pr(), pr({ state: "MERGED", checks: "failing" }), pr({ state: "CLOSED", unresolvedThreads: 2 })),
    ).toEqual([]);
  });

  it("lists the base update, the failing checks and the review comments, in that order", () => {
    const found = items(
      pr({ checks: "failing", checksDetail: { total: 5, passing: 4, failing: 1, pending: 0 } }),
    ).concat(items(pr({ url: "https://github.com/acme/b/pull/2", mergeStateStatus: "BEHIND", unresolvedThreads: 2 })));
    expect(found.map((i) => [i.label, i.task, i.blocking])).toEqual([
      ["pull/1", "fix the 1 failing check", true],
      ["pull/2", "update it from its base branch", false],
      ["pull/2", "address the 2 unresolved review threads", false],
    ]);
  });

  it("prefers conflicts over behind, and threads over a bare changes-requested", () => {
    expect(items(pr({ mergeable: "CONFLICTING", mergeStateStatus: "BEHIND" })).map((i) => i.task)).toEqual([
      "merge its base branch in and resolve the conflicts",
    ]);
    expect(items(pr({ reviewDecision: "CHANGES_REQUESTED" })).map((i) => i.task)).toEqual([
      "address the requested changes",
    ]);
  });
});

describe("fixPrPrompt", () => {
  it("groups the chosen fixes by PR into one line", () => {
    const found = items(
      pr({ checks: "failing", unresolvedThreads: 1 }),
      pr({ url: "https://github.com/acme/b/pull/2", mergeStateStatus: "BEHIND" }),
    );
    expect(fixPrPrompt(found)).toBe(
      "Please work on these pull requests. https://github.com/acme/a/pull/1: fix the failing checks, then address the 1 unresolved review thread. https://github.com/acme/b/pull/2: update it from its base branch. Push when done.",
    );
    expect(fixPrPrompt(found.slice(0, 1))).toBe(
      "Please work on this pull request. https://github.com/acme/a/pull/1: fix the failing checks. Push when done.",
    );
  });
});
