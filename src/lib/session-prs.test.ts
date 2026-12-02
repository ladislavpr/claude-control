import { beforeEach, describe, expect, it, vi } from "vitest";

const getRepoRoot = vi.fn();
const getGitBranch = vi.fn();
const getBranchPr = vi.fn();
const countCommitsNotIn = vi.fn();
vi.mock("./git-info", () => ({ getRepoRoot, getGitBranch, getBranchPr, countCommitsNotIn }));

const { resolveSessionPrs } = await import("./session-prs");

const CWD = "/work/started-here";
const dirs = (...entries: (string | [string, string])[]) =>
  entries.map((e) => (typeof e === "string" ? { dir: e, branch: null } : { dir: e[0], branch: e[1] }));
const prUrl = (root: string, branch: string) => `https://github.com/acme/${root.slice(7)}/pull/${branch}`;
const openPr = (root: string, branch: string) => ({ url: prUrl(root, branch), state: "OPEN", headOid: "pr-head" });

describe("resolveSessionPrs", () => {
  beforeEach(() => {
    getRepoRoot
      .mockReset()
      .mockImplementation(async (d: string) => d.match(/^\/(?:repos\/\w+|work\/started-here)/)?.[0] ?? null);
    getGitBranch.mockReset().mockImplementation(async (root: string) => (root === "/repos/b" ? "main" : "now-branch"));
    getBranchPr.mockReset().mockImplementation(async (root: string, branch: string) => openPr(root, branch));
    countCommitsNotIn.mockReset().mockResolvedValue(0);
  });

  it("lists the PRs of the branches worked on first, then PRs the session opened earlier", async () => {
    const result = await resolveSessionPrs(
      { dirs: dirs("/repos/a/src", "/repos/b"), editedFiles: [], createdPrUrls: ["https://github.com/acme/c/pull/5"] },
      CWD,
      "own-branch",
    );

    expect(result.prUrls).toEqual(["https://github.com/acme/a/pull/now-branch", "https://github.com/acme/c/pull/5"]);
    expect(result.otherRepos).toEqual([
      { path: "/repos/a", name: "a", branch: "now-branch" },
      { path: "/repos/b", name: "b", branch: "main" },
    ]);
    expect(getBranchPr).not.toHaveBeenCalledWith("/repos/b", "main");
  });

  it("uses the branch a commit or push reported, not the one checked out now", async () => {
    const result = await resolveSessionPrs(
      { dirs: dirs(["/repos/a", "pushed-x"]), editedFiles: [], createdPrUrls: [] },
      CWD,
      null,
    );

    expect(result.otherRepos).toEqual([{ path: "/repos/a", name: "a", branch: "pushed-x" }]);
    expect(result.prUrls).toEqual(["https://github.com/acme/a/pull/pushed-x"]);
    expect(getGitBranch).not.toHaveBeenCalled();
  });

  it("takes each repo's newest work: a later edit means the branch checked out now", async () => {
    const result = await resolveSessionPrs(
      { dirs: dirs("/repos/a/src", ["/repos/a", "old-branch"]), editedFiles: [], createdPrUrls: [] },
      CWD,
      null,
    );

    expect(result.otherRepos).toEqual([{ path: "/repos/a", name: "a", branch: "now-branch" }]);
  });

  it("does not list the session's own repo among the other repos, and uses its known branch", async () => {
    const result = await resolveSessionPrs(
      { dirs: dirs(`${CWD}/src`), editedFiles: [], createdPrUrls: [] },
      CWD,
      "own-branch",
    );

    expect(result.otherRepos).toEqual([]);
    expect(getBranchPr).toHaveBeenCalledWith(CWD, "own-branch");
  });

  it("falls back to the branch of the session's directory when the session changed nothing", async () => {
    await resolveSessionPrs({ dirs: [], editedFiles: [], createdPrUrls: [] }, CWD, "own-branch");
    await resolveSessionPrs({ dirs: dirs("/not-a-repo/x"), editedFiles: [], createdPrUrls: [] }, CWD, "own-branch");
    await resolveSessionPrs(null, CWD, "main");

    expect(getBranchPr.mock.calls).toEqual([
      [CWD, "own-branch"],
      [CWD, "own-branch"],
    ]);
  });

  it("keeps at most 4 repos, with a PR each", async () => {
    const result = await resolveSessionPrs(
      {
        dirs: dirs("/repos/r1", "/repos/r2", "/repos/r3", "/repos/r4", "/repos/r5"),
        editedFiles: [],
        createdPrUrls: [],
      },
      CWD,
      null,
    );

    expect(result.otherRepos.map((r) => r.name)).toEqual(["r1", "r2", "r3", "r4"]);
    expect(result.prUrls).toHaveLength(4);
  });

  it("keeps every PR the session opened, up to 12, newest first", async () => {
    const created = Array.from({ length: 15 }, (_, i) => `https://github.com/acme/c/pull/${i + 1}`);
    const result = await resolveSessionPrs({ dirs: [], editedFiles: [], createdPrUrls: created }, CWD, null);

    expect(result.prUrls).toEqual(created.slice(0, 12));
  });
});

describe("resolveSessionPrs: branches with commits no open PR contains", () => {
  const unsubmitted = async (branch: string) =>
    (
      await resolveSessionPrs(
        { dirs: dirs([`/repos/${branch}`, branch]), editedFiles: [], createdPrUrls: [] },
        CWD,
        null,
      )
    ).unsubmittedBranches;
  const commits = (counts: Record<string, number | null>) =>
    countCommitsNotIn.mockImplementation(async (_path: string, _branch: string, ref: string) =>
      ref in counts ? counts[ref] : null,
    );

  beforeEach(() => {
    getRepoRoot.mockReset().mockImplementation(async (d: string) => d.match(/^\/repos\/[\w-]+/)?.[0] ?? null);
    getBranchPr.mockReset().mockResolvedValue(null);
    countCommitsNotIn.mockReset().mockResolvedValue(null);
  });

  it("flags a branch without a PR that has commits the base branch lacks", async () => {
    commits({ "origin/HEAD": 2 });
    expect(await unsubmitted("no-pr")).toEqual([{ path: "/repos/no-pr", name: "no-pr", branch: "no-pr" }]);

    commits({ "origin/HEAD": 0 });
    expect(await unsubmitted("no-pr-yet")).toEqual([]);
  });

  it("compares to origin/main or origin/master when the remote has no default branch set", async () => {
    commits({ "origin/master": 1 });
    expect(await unsubmitted("old-remote")).toHaveLength(1);
    expect(countCommitsNotIn.mock.calls.map((c) => c[2])).toEqual(["origin/HEAD", "origin/main", "origin/master"]);
  });

  it("flags commits not pushed to an open PR, and nothing while the PR has them all", async () => {
    getBranchPr.mockImplementation(async (root: string, branch: string) => openPr(root, branch));
    commits({ "pr-head": 1 });
    expect(await unsubmitted("ahead-of-pr")).toHaveLength(1);

    commits({ "pr-head": 0 });
    expect(await unsubmitted("in-pr")).toEqual([]);
  });

  it("flags commits made after the branch's PR was merged, not the merged ones", async () => {
    getBranchPr.mockImplementation(async (root: string, branch: string) => ({
      ...openPr(root, branch),
      state: "MERGED",
    }));
    commits({ "pr-head": 0, "origin/HEAD": 5 });
    expect(await unsubmitted("merged")).toEqual([]);

    commits({ "pr-head": 3, "origin/HEAD": 5 });
    expect(await unsubmitted("merged-then-more")).toHaveLength(1);
  });

  it("never flags a base branch, nor a branch git cannot compare", async () => {
    commits({ "origin/HEAD": 4 });
    expect(await unsubmitted("main")).toEqual([]);

    commits({});
    expect(await unsubmitted("unknown-refs")).toEqual([]);
  });
});
