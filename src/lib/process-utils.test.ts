import { describe, expect, it } from "vitest";
import { getBatchWorkingDirectories, parseLsofCwds } from "./process-utils";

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
