import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: string[] = [];
const isClaudeProcess = vi.fn();
const killClaudeProcess = vi.fn();
const resolveTerminal = vi.fn();
const closeSession = vi.fn();
vi.mock("@/lib/process-utils", () => ({ isClaudeProcess, killClaudeProcess }));
vi.mock("@/lib/terminal", () => ({ resolveTerminal, closeSession }));

const { POST } = await import("./route");

const post = (body: unknown) =>
  POST(new Request("http://127.0.0.1:3200/api/sessions/close", { method: "POST", body: JSON.stringify(body) }));
const TERMINAL = { app: "iterm", tty: "/dev/ttys007" };

describe("POST /api/sessions/close", () => {
  beforeEach(() => {
    calls.length = 0;
    isClaudeProcess.mockReset().mockResolvedValue(true);
    killClaudeProcess.mockReset().mockImplementation(async () => (calls.push("kill"), true));
    resolveTerminal.mockReset().mockImplementation(async () => (calls.push("resolve"), TERMINAL));
    closeSession.mockReset().mockImplementation(async () => void calls.push("close"));
  });

  it("finds the terminal while the session runs, ends it, then closes the terminal", async () => {
    const res = await post({ pid: 4242 });

    expect(res.status).toBe(200);
    expect(calls).toEqual(["resolve", "kill", "close"]);
    expect(killClaudeProcess).toHaveBeenCalledWith(4242);
    expect(closeSession).toHaveBeenCalledWith(TERMINAL);
  });

  it("rejects a missing, zero, negative, fractional or non-number pid", async () => {
    for (const pid of [undefined, 0, -1, 1.5, "4242", null]) {
      expect((await post({ pid })).status).toBe(400);
    }
    expect(calls).toEqual([]);
  });

  it("refuses a pid that is not a claude process, touching nothing", async () => {
    isClaudeProcess.mockResolvedValue(false);

    expect((await post({ pid: 4242 })).status).toBe(403);
    expect(calls).toEqual([]);
  });

  it("still ends the session when its terminal cannot be found or closed", async () => {
    resolveTerminal.mockRejectedValueOnce(new Error("no tty"));
    expect((await post({ pid: 4242 })).status).toBe(200);
    expect(calls).toEqual(["kill"]);

    closeSession.mockRejectedValueOnce(new Error("osascript failed"));
    expect((await post({ pid: 4242 })).status).toBe(200);
  });
});
