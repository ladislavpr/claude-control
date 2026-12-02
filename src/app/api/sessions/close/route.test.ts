import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: string[] = [];
const killClaudeProcess = vi.fn();
const findSessionTerminal = vi.fn();
const closeSessionTerminal = vi.fn();
vi.mock("@/lib/process-utils", () => ({ killClaudeProcess }));
vi.mock("@/lib/session-terminal", () => ({ findSessionTerminal, closeSessionTerminal }));

const { POST } = await import("./route");

const request = (body: string) =>
  POST(new Request("http://127.0.0.1:3200/api/sessions/close", { method: "POST", body }));
const post = (body: unknown) => request(JSON.stringify(body));
const TERMINAL = { info: { app: "iterm", tty: "/dev/ttys007" }, ancestors: [900, 899] };

describe("POST /api/sessions/close", () => {
  beforeEach(() => {
    calls.length = 0;
    killClaudeProcess.mockReset().mockImplementation(async () => (calls.push("kill"), true));
    findSessionTerminal.mockReset().mockImplementation(async () => (calls.push("find"), TERMINAL));
    closeSessionTerminal.mockReset().mockImplementation(async () => (calls.push("close"), true));
  });

  it("finds the terminal while the session runs, ends it, then closes the terminal", async () => {
    const res = await post({ pid: 4242 });

    expect(await res.json()).toEqual({ ok: true, terminal: "closed" });
    expect(calls).toEqual(["find", "kill", "close"]);
    expect(killClaudeProcess).toHaveBeenCalledWith(4242);
    expect(closeSessionTerminal).toHaveBeenCalledWith(TERMINAL);
  });

  it("rejects a missing, zero, negative, fractional or non-number pid, a null body and bad JSON", async () => {
    for (const pid of [undefined, 0, -1, 1.5, "4242", null]) {
      expect((await post({ pid })).status).toBe(400);
    }
    expect((await post(null)).status).toBe(400);
    expect((await request("{not json")).status).toBe(400);
    expect(calls).toEqual([]);
  });

  it("refuses a pid that is not (or no longer) a claude process, closing nothing", async () => {
    killClaudeProcess.mockResolvedValue(false);

    expect((await post({ pid: 4242 })).status).toBe(403);
    expect(closeSessionTerminal).not.toHaveBeenCalled();
  });

  it("says the terminal stays open when it may not or cannot be closed", async () => {
    closeSessionTerminal.mockResolvedValueOnce(false);
    expect(await (await post({ pid: 4242 })).json()).toEqual({ ok: true, terminal: "left-open" });

    closeSessionTerminal.mockRejectedValueOnce(new Error("osascript failed"));
    expect(await (await post({ pid: 4242 })).json()).toEqual({ ok: true, terminal: "left-open" });
  });

  it("still ends a session whose terminal is unknown, or that has none", async () => {
    findSessionTerminal.mockRejectedValueOnce(new Error("ps failed"));
    expect(await (await post({ pid: 4242 })).json()).toEqual({ ok: true, terminal: "none" });
    expect(calls).toEqual(["kill"]);

    findSessionTerminal.mockResolvedValueOnce(null);
    expect(await (await post({ pid: 4242 })).json()).toEqual({ ok: true, terminal: "none" });
    expect(closeSessionTerminal).not.toHaveBeenCalled();
  });
});
