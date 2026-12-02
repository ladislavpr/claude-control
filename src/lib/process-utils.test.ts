import { execFileSync, spawn } from "child_process";
import { copyFile, mkdtemp, rm } from "fs/promises";
import { tmpdir } from "os";
import { basename, join } from "path";
import { describe, expect, it } from "vitest";
import { getBatchWorkingDirectories, killClaudeProcess, parseLsofCwds } from "./process-utils";

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Runs `binary` under the name `name`, once ps shows it so (right after the fork it is still node). */
async function spawnNamed(name: string, binary: string, args: string[]) {
  const dir = await mkdtemp(join(tmpdir(), "kill-claude-"));
  const path = join(dir, name);
  await copyFile(binary, path);
  const child = spawn(path, args);
  const exited = new Promise<NodeJS.Signals | null>((resolve) => child.on("exit", (_code, signal) => resolve(signal)));
  const comm = () =>
    basename(
      execFileSync("ps", ["-o", "comm=", "-p", String(child.pid)])
        .toString()
        .trim(),
    );
  for (let i = 0; i < 100 && comm() !== name; i++) await new Promise((r) => setTimeout(r, 20));
  const cleanup = async () => {
    child.kill("SIGKILL");
    await rm(dir, { recursive: true, force: true });
  };
  return { pid: child.pid!, exited, cleanup };
}

describe.skipIf(process.platform !== "darwin")("killClaudeProcess (real processes)", () => {
  it("leaves a process that is not claude alone", async () => {
    const other = await spawnNamed("sleep", "/bin/sleep", ["30"]);
    try {
      expect(await killClaudeProcess(other.pid)).toBe(false);
      expect(isAlive(other.pid)).toBe(true);
    } finally {
      await other.cleanup();
    }
  });

  it("ends a claude process", async () => {
    const claude = await spawnNamed("claude", "/bin/sleep", ["30"]);
    try {
      expect(await killClaudeProcess(claude.pid)).toBe(true);
      // SIGTERM, or SIGKILL where the test runner leaves SIGTERM ignored for its children.
      expect(await claude.exited).toMatch(/^SIG(TERM|KILL)$/);
    } finally {
      await claude.cleanup();
    }
  });

  it("ends a claude process that ignores SIGTERM with SIGKILL", async () => {
    const claude = await spawnNamed("claude", "/bin/sh", ["-c", "trap '' TERM; while :; do sleep 0.2; done"]);
    try {
      expect(await killClaudeProcess(claude.pid)).toBe(true);
      expect(await claude.exited).toBe("SIGKILL");
    } finally {
      await claude.cleanup();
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
