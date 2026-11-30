import { appendFile, mkdir, mkdtemp, rm, writeFile } from "fs/promises";
import { homedir, tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readSessionWork, scanTranscript } from "./session-work";

const CWD = "/work/started-here";

/** A transcript line; `cwd` is the Bash tool's directory Claude Code records on each line. */
const line = (type: string, block: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ type, message: { content: [block] }, ...extra });
const toolUse = (id: string, name: string, input: Record<string, unknown>, extra = {}) =>
  line("assistant", { type: "tool_use", id, name, input }, extra);
const toolResult = (id: string, content: unknown, extra = {}) =>
  line("user", { type: "tool_result", tool_use_id: id, content }, extra);
const bash = (id: string, command: string, extra = {}) => toolUse(id, "Bash", { command }, extra);
const at = (second: number) => ({ timestamp: `2026-11-29T10:00:${String(second).padStart(2, "0")}.000Z` });

const scan = (lines: string[]) => scanTranscript(lines, CWD);
const dirsOf = (lines: string[]) => scan(lines).dirs.map((d) => d.dir);

describe("scanTranscript", () => {
  it("records the directories of edited files, most recent first", () => {
    expect(
      dirsOf([
        toolUse("1", "Edit", { file_path: "/repos/a/src/x.ts" }, at(1)),
        toolUse("2", "Write", { file_path: "/repos/b/README.md" }, at(2)),
        toolUse("3", "Edit", { file_path: "/repos/a/src/y.ts" }, at(3)),
      ]),
    ).toEqual(["/repos/a/src", "/repos/b"]);
  });

  it("records the edited files, each with when its last successful edit finished", () => {
    expect(
      scan([
        toolUse("1", "Edit", { file_path: "/repos/a/src/x.ts" }, at(1)),
        toolResult("1", "ok", at(2)),
        toolUse("2", "NotebookEdit", { notebook_path: "/repos/b/n.ipynb" }, at(3)),
        toolResult("2", "ok", at(4)),
        toolUse("3", "Edit", { file_path: "/repos/a/src/x.ts" }, at(5)),
        toolResult("3", "ok", at(6)),
        toolUse("4", "Read", { file_path: "/repos/a/read.ts" }, at(7)),
        toolResult("4", "ok", at(8)),
      ]).editedFiles,
    ).toEqual([
      { path: "/repos/a/src/x.ts", at: Date.parse(at(6).timestamp) },
      { path: "/repos/b/n.ipynb", at: Date.parse(at(4).timestamp) },
    ]);
  });

  it("does not count an edit that was rejected, failed or has no output yet", () => {
    const rejected = line(
      "user",
      { type: "tool_result", tool_use_id: "1", content: "The user doesn't want to proceed", is_error: true },
      at(2),
    );
    expect(
      scan([
        toolUse("1", "Edit", { file_path: "/repos/a/x.ts" }, at(1)),
        rejected,
        toolUse("2", "Write", { file_path: "/repos/a/y.ts" }, at(3)),
      ]).editedFiles,
    ).toEqual([]);
  });

  it("ignores reads and plain commands: only changes count", () => {
    expect(
      dirsOf([toolUse("1", "Read", { file_path: "/repos/a/x.ts" }), bash("2", "cd /repos/b && git status && git log")]),
    ).toEqual([]);
  });

  it("puts a commit or push where it ran: the line's cwd, a cd before it, or its own git -C", () => {
    expect(dirsOf([bash("1", "git commit -m x", { cwd: "/repos/a" })])).toEqual(["/repos/a"]);
    expect(dirsOf([bash("1", "cd /repos/b && git commit -m x", { cwd: "/repos/a" })])).toEqual(["/repos/b"]);
    expect(dirsOf([bash("1", 'cd "/repos/with space"\ngit push')])).toEqual(["/repos/with space"]);
    expect(dirsOf([bash("1", "cd ~/code/c && git push")])).toEqual([`${homedir()}/code/c`]);
    expect(dirsOf([bash("1", "cd sub && git commit -m z", { cwd: "/repos/a" })])).toEqual(["/repos/a/sub"]);
    expect(dirsOf([bash("1", 'git -C "/repos/d e" push')])).toEqual(["/repos/d e"]);
  });

  it("uses the -C of the git call that commits, not of another git call in the command", () => {
    expect(dirsOf([bash("1", "git commit -m x && git -C /repos/other log", { cwd: "/repos/a" })])).toEqual([
      "/repos/a",
    ]);
  });

  it("follows the recorded cwd, not an earlier cd that Claude Code reset", () => {
    expect(
      dirsOf([
        bash("1", "cd /outside/allowed && ls", { cwd: "/repos/a", ...at(1) }),
        bash("2", "git push", { cwd: "/repos/a", ...at(2) }),
      ]),
    ).toEqual(["/repos/a"]);
  });

  it("falls back to the session's directory when no line records a cwd", () => {
    expect(dirsOf([bash("1", "git commit -m x")])).toEqual([CWD]);
  });

  it("skips replayed API requests, which repeat earlier tool calls", () => {
    const blob = JSON.stringify({
      type: "api-request-blob",
      message: {
        role: "assistant",
        content: [{ type: "tool_use", id: "9", name: "Bash", input: { command: "git push" } }],
      },
    });
    expect(dirsOf([blob])).toEqual([]);
  });

  it("collects the PR URLs printed by the session's own gh pr create, most recent first", () => {
    const work = scan([
      bash("1", "gh pr create --title t --body b", { cwd: "/repos/a", ...at(1) }),
      toolResult("1", "https://github.com/acme/a/pull/7\n", at(2)),
      bash("2", "gh pr view https://github.com/other/z/pull/99", { cwd: "/repos/a", ...at(3) }),
      toolResult("2", "title: https://github.com/other/z/pull/99", at(4)),
      bash("3", "gh pr create --fill", { cwd: "/repos/a", ...at(5) }),
      toolResult("3", [{ type: "text", text: "https://github.com/acme/a/pull/8" }], at(6)),
    ]);

    expect(work.createdPrUrls).toEqual(["https://github.com/acme/a/pull/8", "https://github.com/acme/a/pull/7"]);
    expect(work.dirs).toEqual([{ dir: "/repos/a", branch: null }]);
  });

  it("records the branch git commit or git push reported, until a later edit there", () => {
    const committed = [
      bash("1", "git commit -m x", { cwd: "/repos/a", ...at(1) }),
      toolResult("1", "[feature-x 1a2b3c4] x\n 1 file changed", at(2)),
    ];
    expect(scan(committed).dirs).toEqual([{ dir: "/repos/a", branch: "feature-x" }]);

    const pushed = [
      bash("1", "git push -u origin feature-y", { cwd: "/repos/a" }),
      toolResult("1", "To github.com:acme/a.git\n * [new branch]      feature-y -> feature-y"),
    ];
    expect(scan(pushed).dirs).toEqual([{ dir: "/repos/a", branch: "feature-y" }]);

    const editedAfter = [...committed, toolUse("2", "Edit", { file_path: "/repos/a/x.ts" }, at(3))];
    expect(scan(editedAfter).dirs).toEqual([{ dir: "/repos/a", branch: null }]);
  });

  it("skips lines without tool calls and lines that are not JSON", () => {
    expect(dirsOf(['{"type":"assistant","message":{"content":"hi"}}', 'not json "type":"tool_use"'])).toEqual([]);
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

  it("reads only what was appended since the last call, including a line split mid-character", async () => {
    const file = join(dir, "t.jsonl");
    await writeFile(file, `${toolUse("1", "Edit", { file_path: "/repos/a/x.ts" }, at(1))}\n`);
    expect((await readSessionWork(file, CWD)).dirs.map((d) => d.dir)).toEqual(["/repos/a"]);

    // "ů" is two bytes in UTF-8: split the line inside it.
    const next = Buffer.from(`${toolUse("2", "Edit", { file_path: "/repos/ůb/y.ts" }, at(2))}\n`);
    const cut = next.indexOf(Buffer.from("ů")) + 1;
    await appendFile(file, next.subarray(0, cut));
    expect((await readSessionWork(file, CWD)).dirs.map((d) => d.dir)).toEqual(["/repos/a"]);

    await appendFile(file, next.subarray(cut));
    expect((await readSessionWork(file, CWD)).dirs.map((d) => d.dir)).toEqual(["/repos/ůb", "/repos/a"]);
  });

  it("starts over when the transcript was rewritten shorter", async () => {
    const file = join(dir, "t.jsonl");
    await writeFile(file, `${toolUse("1", "Edit", { file_path: "/repos/a/a-long-path/x.ts" })}\n`);
    await readSessionWork(file, CWD);

    await writeFile(file, `${toolUse("2", "Edit", { file_path: "/b/y.ts" })}\n`);
    expect((await readSessionWork(file, CWD)).dirs.map((d) => d.dir)).toEqual(["/b"]);
  });

  it("includes the work of the session's subagents, ordered by time", async () => {
    const file = join(dir, "session.jsonl");
    await writeFile(file, `${toolUse("1", "Edit", { file_path: "/repos/main/x.ts" }, at(1))}\n`);
    await mkdir(join(dir, "session", "subagents"), { recursive: true });
    await writeFile(
      join(dir, "session", "subagents", "agent-1.jsonl"),
      `${toolUse("2", "Write", { file_path: "/repos/sub/y.ts" }, at(2))}\n`,
    );

    expect((await readSessionWork(file, CWD)).dirs.map((d) => d.dir)).toEqual(["/repos/sub", "/repos/main"]);
  });

  it("shares one read between overlapping calls", async () => {
    const file = join(dir, "t.jsonl");
    await writeFile(file, `${toolUse("1", "Edit", { file_path: "/repos/a/x.ts" })}\n`);

    const [first, second] = [readSessionWork(file, CWD), readSessionWork(file, CWD)];

    expect(second).toBe(first);
    expect((await first).dirs).toHaveLength(1);
  });
});
