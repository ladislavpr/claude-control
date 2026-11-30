import { beforeEach, describe, expect, it, vi } from "vitest";

const getChangedFiles = vi.fn();
vi.mock("./git-info", () => ({ getChangedFiles }));

const { resolveUncommitted } = await import("./session-changes");

const repo = (name: string) => ({ path: `/repos/${name}`, name, branch: "feature" });

describe("resolveUncommitted", () => {
  beforeEach(() => getChangedFiles.mockReset());

  it("splits a repo's changes into the session's own files and the rest", async () => {
    getChangedFiles.mockResolvedValue(["/repos/a/src/x.ts", "/repos/a/other.ts", "/repos/a/new/y.ts"]);

    expect(await resolveUncommitted([repo("a")], ["/repos/a/src/x.ts", "/repos/a/new/y.ts", "/repos/b/z.ts"])).toEqual([
      { ...repo("a"), ownFiles: ["src/x.ts", "new/y.ts"], otherFiles: 1 },
    ]);
  });

  it("leaves out clean repos and repos git cannot read", async () => {
    getChangedFiles.mockImplementation(async (root: string) => (root === "/repos/clean" ? [] : null));

    expect(await resolveUncommitted([repo("clean"), repo("broken")], [])).toEqual([]);
  });

  it("asks git once per repo while its answer is fresh", async () => {
    getChangedFiles.mockResolvedValue(["/repos/cached/x.ts"]);

    await resolveUncommitted([repo("cached")], []);
    await resolveUncommitted([repo("cached")], ["/repos/cached/x.ts"]);

    expect(getChangedFiles).toHaveBeenCalledTimes(1);
  });
});
