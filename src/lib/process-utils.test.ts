import { spawn } from "child_process";
import { copyFile, mkdtemp, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { describe, expect, it } from "vitest";
import { getBatchWorkingDirectories, isClaudeProcess, killClaudeProcess, parseLsofCwds } from "./process-utils";

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe.skipIf(process.platform !== "darwin")("killClaudeProcess (real processes)", () => {
  it("leaves a process that is not claude alone", async () => {
    const child = spawn("sleep", ["30"]);
    try {
      expect(await killClaudeProcess(child.pid!)).toBe(false);
      expect(isAlive(child.pid!)).toBe(true);
    } finally {
      child.kill("SIGKILL");
    }
  });

  it("ends a claude process", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kill-claude-"));
    const claude = join(dir, "claude");
    await copyFile("/bin/sleep", claude);
    const child = spawn(claude, ["30"]);
    const exited = new Promise((resolve) => child.on("exit", resolve));
    try {
      // Until ps shows it under its own name: right after the fork it is still node.
      for (let i = 0; i < 50 && !(await isClaudeProcess(child.pid!)); i++) await new Promise((r) => setTimeout(r, 20));

      expect(await killClaudeProcess(child.pid!)).toBe(true);
      await exited;
    } finally {
      child.kill("SIGKILL");
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("parseLsofCwds", () => {
  it("maps each pid to its cwd and skips the fd lines", () => {
    expect(parseLsofCwds("p12\nfcwd\nn/Users/me/repo\np34\nfcwd\nn/tmp\n")).toEqual(
      new Map([
        [12, "/Users/me/repo"],
        [34, "/tmp"],
      ]),
    );
  });

  it("returns an empty map for empty output", () => {
    expect(parseLsofCwds("").size).toBe(0);
  });
});

describe.skipIf(process.platform !== "darwin")("getBatchWorkingDirectories (real lsof)", () => {
  it("returns only the requested pids", async () => {
    const cwds = await getBatchWorkingDirectories([process.pid]);

    expect([...cwds.keys()]).toEqual([process.pid]);
    expect(cwds.get(process.pid)).toBe(process.cwd());
  });

  it("keeps the live pids when another requested pid has exited (lsof exits with 1)", async () => {
    const cwds = await getBatchWorkingDirectories([process.pid, 999_999]);

    expect(cwds.get(process.pid)).toBe(process.cwd());
    expect(cwds.has(999_999)).toBe(false);
  });
});
