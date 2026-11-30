import { execFileSync } from "child_process";
import { mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { countCommitsNotIn } from "./git-info";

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
