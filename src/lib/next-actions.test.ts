import { describe, expect, it } from "vitest";
import {
  canTakePrompt,
  changesTip,
  commitPrompt,
  fixPrPrompt,
  isReadyToMerge,
  mergePrPrompt,
  prFixItems,
  renameCommand,
} from "./next-actions";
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
  reviewDecision: "APPROVED",
  mergeable: "MERGEABLE",
  mergeStateStatus: "CLEAN",
  unresolvedThreads: 0,
  commentCount: 0,
  headOid: "abc123",
  autoMerge: false,
  inMergeQueue: false,
  draft: false,
  ...overrides,
});
const items = (...statuses: PrStatus[]) =>
  prFixItems(statuses.map((status) => ({ url: status.url, label: status.url.slice(-6), status })));

describe("canTakePrompt", () => {
  it("is true only for a live session idle at its input", () => {
    expect(canTakePrompt(1, "idle")).toBe(true);
    // A permission or question prompt is on screen: typing would answer it.
    expect(canTakePrompt(1, "waiting")).toBe(false);
    expect(canTakePrompt(1, "working")).toBe(false);
    expect(canTakePrompt(null, "idle")).toBe(false);
  });
});

describe("commitPrompt", () => {
  it("names the repo, its branch and the session's files, and keeps it off other sessions' work", () => {
    expect(commitPrompt(changes(["src/x.ts", "README.md"]))).toBe(
      "Commit your uncommitted changes in /repos/a (branch feature): src/x.ts, README.md.",
    );
    expect(commitPrompt({ ...changes(["x.ts"], 2), branch: null })).toBe(
      "Commit your uncommitted changes in /repos/a: x.ts. Other uncommitted changes there may belong to other sessions: leave them alone, except files your own commands generated for these changes (such as a lockfile).",
    );
  });

  it("names every file, so the session never has to guess which are its own", () => {
    const files = Array.from({ length: 40 }, (_, i) => `f${i}.ts`);
    expect(commitPrompt(changes(files))).toMatch(/f38\.ts, f39\.ts\.$/);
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
  it("lists nothing for a healthy, merged, closed, queued or stale PR", () => {
    expect(
      items(
        pr(),
        pr({ state: "MERGED", checks: "failing" }),
        pr({ state: "CLOSED", unresolvedThreads: 2 }),
        pr({ inMergeQueue: true, mergeStateStatus: "BEHIND", checks: "failing" }),
        pr({ staleFrom: 1, checks: "failing" }),
      ),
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

describe("isReadyToMerge", () => {
  it("is true for an open PR without merge blockers, failing checks or open review", () => {
    expect(isReadyToMerge(pr())).toBe(true);
    expect(isReadyToMerge(pr({ mergeStateStatus: "HAS_HOOKS" }))).toBe(true);
    // A repo without required reviews or CI.
    expect(isReadyToMerge(pr({ reviewDecision: null, checks: "none" }))).toBe(true);
  });

  it("is false while anything blocks, is pending or optional checks fail, and for a closed PR", () => {
    for (const mergeStateStatus of ["BLOCKED", "BEHIND", "DIRTY", "DRAFT", "UNSTABLE", "UNKNOWN"] as const) {
      expect(isReadyToMerge(pr({ mergeStateStatus }))).toBe(false);
    }
    expect(isReadyToMerge(pr({ state: "MERGED" }))).toBe(false);
  });

  it("is false when GitHub says CLEAN but the PR still needs work (a branch without protection)", () => {
    expect(isReadyToMerge(pr({ checks: "failing" }))).toBe(false);
    expect(isReadyToMerge(pr({ checks: "pending" }))).toBe(false);
    expect(isReadyToMerge(pr({ reviewDecision: "CHANGES_REQUESTED" }))).toBe(false);
    expect(isReadyToMerge(pr({ reviewDecision: "REVIEW_REQUIRED" }))).toBe(false);
    expect(isReadyToMerge(pr({ unresolvedThreads: 1 }))).toBe(false);
  });

  it("is false once auto-merge is set or the PR is queued: GitHub merges it on its own", () => {
    expect(isReadyToMerge(pr({ autoMerge: true }))).toBe(false);
    expect(isReadyToMerge(pr({ inMergeQueue: true }))).toBe(false);
    expect(isReadyToMerge(pr({ draft: true }))).toBe(false);
  });

  it("is false for a stale status: GitHub could not be read since it went out of date", () => {
    expect(isReadyToMerge(pr({ staleFrom: 1 }))).toBe(false);
  });
});

describe("mergePrPrompt", () => {
  it("ties the merge to the head commit that was seen, and forbids bypassing protection", () => {
    expect(mergePrPrompt(pr())).toBe(
      "Merge the pull request https://github.com/acme/a/pull/1 only if its head is still abc123 (gh pr merge --match-head-commit abc123): GitHub reported no merge blockers. Do not bypass branch protection (no --admin); if GitHub refuses, tell me why.",
    );
    expect(mergePrPrompt(pr({ headOid: null }))).toMatch(
      /^Merge the pull request https:\/\/github.com\/acme\/a\/pull\/1: /,
    );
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

describe("renameCommand", () => {
  it("types the title as one line", () => {
    expect(renameCommand("Close button (ORB-1)")).toBe("/rename Close button (ORB-1)");
    expect(renameCommand("  two\nlines \t here ")).toBe("/rename two lines here");
  });

  it("has nothing to type for no title", () => {
    expect(renameCommand(undefined)).toBeNull();
    expect(renameCommand(" \n ")).toBeNull();
  });
});
