import { appendFile, mkdtemp, rm, writeFile } from "fs/promises";
import { homedir, tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getRepoRoot = vi.fn();
const getGitBranch = vi.fn();
const getPrUrl = vi.fn();
vi.mock("./git-info", () => ({ getRepoRoot, getGitBranch, getPrUrl }));

const { newScanState, readSessionWork, resolveSessionWork, scanLine, workOf } = await import("./session-work");

const CWD = "/work/started-here";

const toolUse = (id: string, name: string, input: Record<string, unknown>) =>
  JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] } });
const toolResult = (id: string, content: unknown) =>
  JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content }] } });
const bash = (id: string, command: string) => toolUse(id, "Bash", { command });

function scan(lines: string[]) {
  const state = newScanState();
  for (const line of lines) scanLine(state, line, CWD);
  return workOf(state);
}

describe("scanLine", () => {
  it("records the directories of edited files, most recent first", () => {
    const work = scan([
      toolUse("1", "Edit", { file_path: "/repos/a/src/x.ts" }),
      toolUse("2", "Write", { file_path: "/repos/b/README.md" }),
      toolUse("3", "Edit", { file_path: "/repos/a/src/y.ts" }),
    ]);

    expect(work.dirs).toEqual(["/repos/a/src", "/repos/b"]);
  });

  it("ignores reads and plain commands: only changes count", () => {
    const work = scan([
      toolUse("1", "Read", { file_path: "/repos/a/x.ts" }),
      bash("2", "cd /repos/b && git status && git log"),
    ]);

    expect(work.dirs).toEqual([]);
  });

  it("puts commits and pushes where the command ran: cd, git -C, or the Bash tool's last cd", () => {
    expect(scan([bash("1", "cd /repos/a && git commit -m x")]).dirs).toEqual(["/repos/a"]);
    expect(scan([bash("1", "git -C /repos/b push origin x")]).dirs).toEqual(["/repos/b"]);
    expect(scan([bash("1", 'cd "/repos/with space"'), bash("2", "git push")]).dirs).toEqual(["/repos/with space"]);
    expect(scan([bash("1", "cd ~/code/c && npm test"), bash("2", "git commit -m y")]).dirs).toEqual([
      `${homedir()}/code/c`,
    ]);
    expect(scan([bash("1", "cd /repos/a"), bash("2", "cd sub && git commit -m z")]).dirs).toEqual(["/repos/a/sub"]);
  });

  it("falls back to the session's directory for a commit with no cd seen", () => {
    expect(scan([bash("1", "git commit -m x")]).dirs).toEqual([CWD]);
  });

  it("collects the PR URLs printed by the session's own gh pr create, most recent first", () => {
    const work = scan([
      bash("1", "cd /repos/a && gh pr create --title t --body b"),
      toolResult("1", "https://github.com/acme/a/pull/7\n"),
      bash("2", "gh pr view https://github.com/other/z/pull/99"),
      toolResult("2", "title: https://github.com/other/z/pull/99"),
      bash("3", "gh pr create --fill"),
      toolResult("3", [{ type: "text", text: "https://github.com/acme/a/pull/8" }]),
    ]);

    expect(work.createdPrUrls).toEqual(["https://github.com/acme/a/pull/8", "https://github.com/acme/a/pull/7"]);
    expect(work.dirs).toEqual(["/repos/a"]); // the first cd carries over to the second gh pr create
  });

  it("skips lines without tool calls and lines that are not JSON", () => {
    expect(scan(['{"type":"assistant","message":{"content":"hi"}}', 'not json "tool_use"']).dirs).toEqual([]);
  });
});

describe("readSessionWork", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "session-work-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("reads only what was appended since the last call, including a line split across calls", async () => {
    const file = join(dir, "t.jsonl");
    await writeFile(file, `${toolUse("1", "Edit", { file_path: "/repos/a/x.ts" })}\n`);
    expect((await readSessionWork(file, CWD)).dirs).toEqual(["/repos/a"]);

    const next = toolUse("2", "Edit", { file_path: "/repos/b/y.ts" });
    await appendFile(file, next.slice(0, 20));
    expect((await readSessionWork(file, CWD)).dirs).toEqual(["/repos/a"]);

    await appendFile(file, `${next.slice(20)}\n`);
    expect((await readSessionWork(file, CWD)).dirs).toEqual(["/repos/b", "/repos/a"]);
  });

  it("starts over when the transcript was rewritten shorter", async () => {
    const file = join(dir, "t.jsonl");
    await writeFile(file, `${toolUse("1", "Edit", { file_path: "/repos/a/a-long-path/x.ts" })}\n`);
    await readSessionWork(file, CWD);

    await writeFile(file, `${toolUse("2", "Edit", { file_path: "/b/y.ts" })}\n`);
    expect((await readSessionWork(file, CWD)).dirs).toEqual(["/b"]);
  });
});

describe("resolveSessionWork", () => {
  beforeEach(() => {
    getRepoRoot
      .mockReset()
      .mockImplementation(async (d: string) => d.match(/^\/(?:repos\/\w+|work\/started-here)/)?.[0] ?? null);
    getGitBranch.mockReset().mockImplementation(async (root: string) => (root === "/repos/b" ? "main" : "feature-x"));
    getPrUrl
      .mockReset()
      .mockImplementation(async (root: string, branch: string) =>
        root === "/repos/a" ? `https://github.com/acme/a/pull/1?branch=${branch}` : null,
      );
  });

  it("lists the created PRs first, then the PRs of the branches in the changed repos", async () => {
    const result = await resolveSessionWork(
      { dirs: ["/repos/a/src", "/repos/b"], createdPrUrls: ["https://github.com/acme/c/pull/5"] },
      CWD,
      "some-branch",
    );

    expect(result.prUrls).toEqual([
      "https://github.com/acme/c/pull/5",
      "https://github.com/acme/a/pull/1?branch=feature-x",
    ]);
    expect(result.otherRepos).toEqual([
      { path: "/repos/a", name: "a", branch: "feature-x" },
      { path: "/repos/b", name: "b", branch: "main" },
    ]);
    expect(getPrUrl).not.toHaveBeenCalledWith("/repos/b", "main");
    expect(getPrUrl).not.toHaveBeenCalledWith(CWD, "some-branch");
  });

  it("does not list the session's own repo among the other repos, and uses its known branch", async () => {
    const result = await resolveSessionWork({ dirs: [`${CWD}/src`], createdPrUrls: [] }, CWD, "own-branch");

    expect(result.otherRepos).toEqual([]);
    expect(getPrUrl).toHaveBeenCalledWith(CWD, "own-branch");
  });

  it("falls back to the branch of the session's directory when the session changed nothing", async () => {
    await resolveSessionWork({ dirs: [], createdPrUrls: [] }, CWD, "own-branch");
    await resolveSessionWork(null, CWD, "main");

    expect(getPrUrl.mock.calls).toEqual([[CWD, "own-branch"]]);
  });
});
