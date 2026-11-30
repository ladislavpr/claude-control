import { execFileSync } from "child_process";
import { mkdir, mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { countCommitsNotIn, getChangedFiles } from "./git-info";

describe("countCommitsNotIn", () => {
  let repo: string;
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  const commit = async (name: string) => {
    await writeFile(join(repo, name), name);
    git("add", name);
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", name);
  };

  beforeAll(async () => {
    repo = await mkdtemp(join(tmpdir(), "git-info-"));
    git("init", "-qb", "main");
    await commit("base");
    git("checkout", "-qb", "feature");
    await commit("one");
    await commit("two");
  });
  afterAll(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  it("counts the branch's commits the ref does not have", async () => {
    expect(await countCommitsNotIn(repo, "feature", "main")).toBe(2);
    expect(await countCommitsNotIn(repo, "feature", "feature")).toBe(0);
  });

  it("is null when a ref does not exist here", async () => {
    expect(await countCommitsNotIn(repo, "feature", "origin/HEAD")).toBeNull();
    expect(await countCommitsNotIn(repo, "gone", "main")).toBeNull();
  });
});

describe("getChangedFiles", () => {
  let repo: string;
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();

  beforeAll(async () => {
    repo = await mkdtemp(join(tmpdir(), "git-changes-"));
    git("init", "-qb", "main");
    for (const name of ["kept.ts", "edited.ts", "staged.ts", "old name.ts"]) await writeFile(join(repo, name), name);
    git("add", ".");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "base");
    await writeFile(join(repo, "edited.ts"), "changed");
    await writeFile(join(repo, "staged.ts"), "changed");
    git("add", "staged.ts");
    git("mv", "old name.ts", "new name.ts");
    await mkdir(join(repo, "new-dir"));
    await writeFile(join(repo, "new-dir", "untracked.ts"), "new");
    await writeFile(join(repo, "untracked.ts"), "new");
  });
  afterAll(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  it("lists modified, staged, renamed and untracked files as absolute paths, a new directory as one entry", async () => {
    const files = await getChangedFiles(repo);
    expect(files?.sort()).toEqual(
      ["edited.ts", "new name.ts", "new-dir/", "staged.ts", "untracked.ts"].map((f) => join(repo, f)).sort(),
    );
  });

  it("is null outside a repo", async () => {
    expect(await getChangedFiles(tmpdir())).toBeNull();
  });
});
