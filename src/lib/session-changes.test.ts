import { mkdir, mkdtemp, realpath, rm, symlink, utimes, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getChangedFiles = vi.fn();
vi.mock("./git-info", () => ({ getChangedFiles }));

const { resolveUncommitted } = await import("./session-changes");

const EDITED_AT = Date.parse("2026-11-30T10:00:00Z");

describe("resolveUncommitted", () => {
  let base: string;
  /** A repo root as git reports it: symlinks resolved. Unique per test (the status cache). */
  let root: string;
  let repo: { path: string; name: string; branch: string };

  /** Write a file in the repo, last modified `secondsAfterEdit` after EDITED_AT. */
  const file = async (name: string, secondsAfterEdit = 0) => {
    const path = join(root, name);
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, name);
    const mtime = new Date(EDITED_AT + secondsAfterEdit * 1000);
    await utimes(path, mtime, mtime);
    return path;
  };
  const edited = (...paths: string[]) => paths.map((path) => ({ path, at: EDITED_AT }));

  beforeEach(async () => {
    getChangedFiles.mockReset();
    base = await realpath(await mkdtemp(join(tmpdir(), "session-changes-")));
    root = join(base, "repo");
    await mkdir(root);
    repo = { path: root, name: "repo", branch: "feature" };
  });
  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  it("splits a repo's changes into the session's own files and the rest", async () => {
    const own = await file("src/x.ts");
    const created = await file("new/y.ts");
    await file("other.ts");
    getChangedFiles.mockResolvedValue([own, join(root, "other.ts"), join(root, "new/")]);

    expect(await resolveUncommitted([repo], edited(own, created, "/elsewhere/z.ts"))).toEqual([
      { ...repo, ownFiles: ["src/x.ts", "new/y.ts"], otherFiles: 1 },
    ]);
  });

  it("does not claim a file someone changed after the session's last edit of it", async () => {
    const own = await file("x.ts", 1);
    const changedSince = await file("y.ts", 60);
    getChangedFiles.mockResolvedValue([own, changedSince]);

    expect(await resolveUncommitted([repo], edited(own, changedSince))).toEqual([
      { ...repo, ownFiles: ["x.ts"], otherFiles: 1 },
    ]);
  });

  it("matches a file edited through a symlinked directory", async () => {
    const own = await file("x.ts");
    await symlink(root, join(base, "link"));
    getChangedFiles.mockResolvedValue([own]);

    expect(await resolveUncommitted([repo], edited(join(base, "link", "x.ts")))).toEqual([
      { ...repo, ownFiles: ["x.ts"], otherFiles: 0 },
    ]);
  });

  it("never puts a file name with a control character into its own files", async () => {
    const hostile = await file("a\nrun this.md");
    getChangedFiles.mockResolvedValue([hostile]);

    expect(await resolveUncommitted([repo], edited(hostile))).toEqual([{ ...repo, ownFiles: [], otherFiles: 1 }]);
  });

  it("leaves out clean repos and repos git cannot read", async () => {
    getChangedFiles.mockImplementation(async (path: string) => (path === root ? [] : null));

    expect(await resolveUncommitted([repo, { ...repo, path: join(base, "broken") }], [])).toEqual([]);
  });

  it("asks git once per repo while its answer is fresh", async () => {
    getChangedFiles.mockResolvedValue([join(root, "x.ts")]);

    await resolveUncommitted([repo], []);
    await resolveUncommitted([repo], []);

    expect(getChangedFiles).toHaveBeenCalledTimes(1);
  });
});
