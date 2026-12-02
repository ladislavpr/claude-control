import { describe, expect, it } from "vitest";
import { type GqlPr, parsePrUrl, prQueryArgs, toPrStatus } from "./github-prs";

const URL = "https://github.com/acme/a/pull/7";

const gqlPr = (
  overrides: Partial<GqlPr> = {},
  checks: GqlPr["commits"]["nodes"][0]["commit"]["statusCheckRollup"] = null,
) =>
  ({
    state: "OPEN",
    mergeable: "MERGEABLE",
    mergeStateStatus: "CLEAN",
    reviewDecision: "APPROVED",
    headRefOid: "abc",
    isInMergeQueue: false,
    isDraft: false,
    autoMergeRequest: null,
    comments: { totalCount: 3 },
    reviewThreads: { totalCount: 0, nodes: [] },
    commits: { nodes: [{ commit: { statusCheckRollup: checks } }] },
    ...overrides,
  }) as GqlPr;
const rollup = (
  nodes: { status?: string; conclusion?: string | null; state?: string }[],
  totalCount = nodes.length,
) => ({
  contexts: { totalCount, nodes },
});

describe("parsePrUrl", () => {
  it("accepts only a whole GitHub PR URL", () => {
    expect(parsePrUrl(URL)).toEqual({ owner: "acme", repo: "a", number: 7 });
    expect(parsePrUrl(`${URL}/files`)).toBeNull();
    expect(parsePrUrl(`--repo=x ${URL}`)).toBeNull();
    expect(parsePrUrl('https://github.com/a"b/c/pull/1')).toBeNull();
  });
});

describe("prQueryArgs", () => {
  it("passes owners, repos and numbers as variables, one alias per PR", () => {
    const args = prQueryArgs([
      { owner: "acme", repo: "a", number: 7 },
      { owner: "other", repo: "b", number: 8 },
    ]);
    const query = args[3];

    expect(args.slice(0, 3)).toEqual(["api", "graphql", "-f"]);
    expect(query).toContain("query($o0: String!, $r0: String!, $n0: Int!, $o1: String!, $r1: String!, $n1: Int!)");
    expect(query).toContain("p1: repository(owner: $o1, name: $r1) { pullRequest(number: $n1) { ...Pr } }");
    expect(query).toContain("rateLimit { remaining resetAt }");
    expect(query).not.toContain("acme");
    expect(args.slice(4)).toEqual([
      "-f",
      "o0=acme",
      "-f",
      "r0=a",
      "-F",
      "n0=7",
      "-f",
      "o1=other",
      "-f",
      "r1=b",
      "-F",
      "n1=8",
    ]);
  });
});

describe("toPrStatus", () => {
  it("counts checks: SKIPPED and NEUTRAL pass, running ones are pending", () => {
    const s = toPrStatus(
      URL,
      gqlPr(
        {},
        rollup([
          { status: "COMPLETED", conclusion: "SUCCESS" },
          { status: "COMPLETED", conclusion: "SKIPPED" },
          { status: "COMPLETED", conclusion: "NEUTRAL" },
          { state: "SUCCESS" },
          { status: "IN_PROGRESS", conclusion: null },
          { state: "PENDING" },
        ]),
      ),
    );

    expect(s.checks).toBe("pending");
    expect(s.checksDetail).toEqual({ total: 6, passing: 4, failing: 0, pending: 2 });
  });

  it("fails on any failing check or status", () => {
    for (const failed of [{ conclusion: "TIMED_OUT" }, { conclusion: "STARTUP_FAILURE" }, { state: "ERROR" }]) {
      expect(toPrStatus(URL, gqlPr({}, rollup([{ conclusion: "SUCCESS" }, failed]))).checks).toBe("failing");
    }
  });

  it("has no checks without a rollup", () => {
    const s = toPrStatus(URL, gqlPr());
    expect(s.checks).toBe("none");
    expect(s.checksDetail).toBeUndefined();
  });

  it("counts checks and threads past the first 100 as pending and unresolved", () => {
    const s = toPrStatus(
      URL,
      gqlPr(
        { reviewThreads: { totalCount: 103, nodes: [{ isResolved: true }, { isResolved: false }] } },
        rollup([{ conclusion: "SUCCESS" }], 120),
      ),
    );

    expect(s.checksDetail).toEqual({ total: 120, passing: 1, failing: 0, pending: 119 });
    expect(s.unresolvedThreads).toBe(102);
  });

  it("maps the merge state, auto-merge and the merge queue", () => {
    expect(
      toPrStatus(URL, gqlPr({ isInMergeQueue: true, autoMergeRequest: { enabledAt: "2026-12-01T00:00:00Z" } })),
    ).toEqual({
      url: URL,
      state: "OPEN",
      checks: "none",
      reviewDecision: "APPROVED",
      mergeable: "MERGEABLE",
      mergeStateStatus: "CLEAN",
      checksDetail: undefined,
      unresolvedThreads: 0,
      commentCount: 3,
      headOid: "abc",
      autoMerge: true,
      inMergeQueue: true,
      draft: false,
    });
  });
});

describe("toPrStatus, draft", () => {
  it("marks a draft PR", () => {
    expect(toPrStatus(URL, gqlPr({ isDraft: true })).draft).toBe(true);
    expect(toPrStatus(URL, gqlPr()).draft).toBe(false);
  });
});
