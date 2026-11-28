import { chmod, mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { claudeRunPids, createLimiter, runClaudePrint } from "./claude-cli";

describe("runClaudePrint", () => {
  let dir: string;
  const fake = async (name: string, body: string) => {
    const path = join(dir, name);
    await writeFile(path, `#!/bin/sh\n${body}\n`);
    await chmod(path, 0o755);
    return path;
  };

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cc-cli-"));
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("passes the input on stdin and returns result and structured output", async () => {
    const bin = await fake(
      "ok",
      `input=$(cat); printf '{"is_error":false,"result":"%s","structured_output":{"n":1}}' "$input"`,
    );

    await expect(runClaudePrint({ args: ["-p"], input: "hello", timeoutMs: 5000, bin })).resolves.toEqual({
      result: "hello",
      structuredOutput: { n: 1 },
    });
    expect(claudeRunPids.size).toBe(0);
  });

  it("does not pass Claude Code's nesting env vars to the child", async () => {
    process.env.CLAUDECODE = "1";
    process.env.CLAUDE_CODE_ENTRYPOINT = "cli";
    const bin = await fake(
      "env",
      `printf '{"result":"%s|%s"}' "\${CLAUDECODE:-unset}" "\${CLAUDE_CODE_ENTRYPOINT:-unset}"`,
    );
    try {
      expect((await runClaudePrint({ args: [], input: "", timeoutMs: 5000, bin })).result).toBe("unset|unset");
    } finally {
      delete process.env.CLAUDECODE;
      delete process.env.CLAUDE_CODE_ENTRYPOINT;
    }
  });

  it("rejects an is_error result and non-JSON output", async () => {
    const failing = await fake("failing", `cat >/dev/null; echo '{"is_error":true,"result":"Not logged in"}'`);
    const garbage = await fake("garbage", "cat >/dev/null; echo 'oops' >&2; exit 3");

    await expect(runClaudePrint({ args: [], input: "", timeoutMs: 5000, bin: failing })).rejects.toThrow(
      "claude -p failed: Not logged in",
    );
    await expect(runClaudePrint({ args: [], input: "", timeoutMs: 5000, bin: garbage })).rejects.toThrow(
      "claude -p exited with 3: oops",
    );
  });

  it("survives a child that exits without reading a large input (EPIPE)", async () => {
    const bin = await fake("early-exit", "exit 1");

    await expect(
      runClaudePrint({ args: [], input: "x".repeat(4 * 1024 * 1024), timeoutMs: 5000, bin }),
    ).rejects.toThrow("exited with 1");
  });

  it("rejects when the CLI does not exist", async () => {
    await expect(
      runClaudePrint({ args: [], input: "x".repeat(1024 * 1024), timeoutMs: 5000, bin: join(dir, "missing") }),
    ).rejects.toThrow(/ENOENT/);
  });

  it("times out and kills a child that hangs", async () => {
    const bin = await fake("hang", "sleep 30");
    const started = Date.now();

    await expect(runClaudePrint({ args: [], input: "", timeoutMs: 300, bin })).rejects.toThrow("timed out");
    expect(Date.now() - started).toBeLessThan(5000);
  });
});

describe("createLimiter", () => {
  it("never runs more than the limit and starts waiting jobs in order", async () => {
    const withSlot = createLimiter(3);
    let active = 0;
    let peak = 0;
    const started: number[] = [];
    const releases: (() => void)[] = [];

    const jobs = Array.from({ length: 7 }, (_, i) =>
      withSlot(async () => {
        started.push(i);
        active++;
        peak = Math.max(peak, active);
        await new Promise<void>((resolve) => releases.push(resolve));
        active--;
      }),
    );

    for (let round = 0; round < 7; round++) {
      await new Promise((r) => setTimeout(r, 0));
      // A new caller arriving between a release and the next start must still wait its turn.
      if (round === 1) jobs.push(withSlot(async () => void started.push(99)));
      releases.shift()?.();
    }
    for (let i = 0; i < 5; i++) {
      await new Promise((r) => setTimeout(r, 0));
      releases.shift()?.();
    }
    await Promise.all(jobs);

    expect(peak).toBe(3);
    expect(started.slice(0, 7)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(started).toContain(99);
  });
});
