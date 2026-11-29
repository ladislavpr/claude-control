import { beforeEach, describe, expect, it, vi } from "vitest";

const getRepoRoot = vi.fn();
const getGitBranch = vi.fn();
const getPrUrl = vi.fn();
vi.mock("./git-info", () => ({ getRepoRoot, getGitBranch, getPrUrl }));

const { resolveSessionPrs } = await import("./session-prs");

const CWD = "/work/started-here";
const dirs = (...entries: (string | [string, string])[]) =>
  entries.map((e) => (typeof e === "string" ? { dir: e, branch: null } : { dir: e[0], branch: e[1] }));

describe("resolveSessionPrs", () => {
  beforeEach(() => {
    getRepoRoot
      .mockReset()
      .mockImplementation(async (d: string) => d.match(/^\/(?:repos\/\w+|work\/started-here)/)?.[0] ?? null);
    getGitBranch.mockReset().mockImplementation(async (root: string) => (root === "/repos/b" ? "main" : "now-branch"));
    getPrUrl
      .mockReset()
      .mockImplementation(
        async (root: string, branch: string) => `https://github.com/acme/${root.slice(7)}/pull/${branch}`,
      );
  });

  it("lists the PRs of the branches worked on first, then PRs the session opened earlier", async () => {
    const result = await resolveSessionPrs(
      { dirs: dirs("/repos/a/src", "/repos/b"), createdPrUrls: ["https://github.com/acme/c/pull/5"] },
      CWD,
      "own-branch",
    );

    expect(result.prUrls).toEqual(["https://github.com/acme/a/pull/now-branch", "https://github.com/acme/c/pull/5"]);
    expect(result.otherRepos).toEqual([
      { path: "/repos/a", name: "a", branch: "now-branch" },
      { path: "/repos/b", name: "b", branch: "main" },
    ]);
    expect(getPrUrl).not.toHaveBeenCalledWith("/repos/b", "main");
  });

  it("uses the branch a commit or push reported, not the one checked out now", async () => {
    const result = await resolveSessionPrs({ dirs: dirs(["/repos/a", "pushed-x"]), createdPrUrls: [] }, CWD, null);

    expect(result.otherRepos).toEqual([{ path: "/repos/a", name: "a", branch: "pushed-x" }]);
    expect(result.prUrls).toEqual(["https://github.com/acme/a/pull/pushed-x"]);
    expect(getGitBranch).not.toHaveBeenCalled();
  });

  it("takes each repo's newest work: a later edit means the branch checked out now", async () => {
    const result = await resolveSessionPrs(
      { dirs: dirs("/repos/a/src", ["/repos/a", "old-branch"]), createdPrUrls: [] },
      CWD,
      null,
    );

    expect(result.otherRepos).toEqual([{ path: "/repos/a", name: "a", branch: "now-branch" }]);
  });

  it("does not list the session's own repo among the other repos, and uses its known branch", async () => {
    const result = await resolveSessionPrs({ dirs: dirs(`${CWD}/src`), createdPrUrls: [] }, CWD, "own-branch");

    expect(result.otherRepos).toEqual([]);
    expect(getPrUrl).toHaveBeenCalledWith(CWD, "own-branch");
  });

  it("falls back to the branch of the session's directory when the session changed nothing", async () => {
    await resolveSessionPrs({ dirs: [], createdPrUrls: [] }, CWD, "own-branch");
    await resolveSessionPrs({ dirs: dirs("/not-a-repo/x"), createdPrUrls: [] }, CWD, "own-branch");
    await resolveSessionPrs(null, CWD, "main");

    expect(getPrUrl.mock.calls).toEqual([
      [CWD, "own-branch"],
      [CWD, "own-branch"],
    ]);
  });

  it("keeps at most 4 repos and 3 PRs", async () => {
    const result = await resolveSessionPrs(
      { dirs: dirs("/repos/r1", "/repos/r2", "/repos/r3", "/repos/r4", "/repos/r5"), createdPrUrls: [] },
      CWD,
      null,
    );

    expect(result.otherRepos.map((r) => r.name)).toEqual(["r1", "r2", "r3", "r4"]);
    expect(result.prUrls).toHaveLength(3);
  });
});
