import { beforeEach, describe, expect, it, vi } from "vitest";

const isClaudeProcess = vi.fn();
const resolveTerminal = vi.fn();
const raiseSession = vi.fn();
vi.mock("@/lib/process-utils", () => ({ isClaudeProcess }));
vi.mock("@/lib/terminal", () => ({
  resolveTerminal,
  raiseSession,
  focusSession: vi.fn(),
  sendKeystroke: vi.fn(),
  sendText: vi.fn(),
}));

const { POST } = await import("./route");

const post = (body: unknown) =>
  POST(new Request("http://127.0.0.1:3200/api/actions/open", { method: "POST", body: JSON.stringify(body) }));

describe("POST /api/actions/open, raise", () => {
  beforeEach(() => {
    isClaudeProcess.mockReset().mockResolvedValue(true);
    resolveTerminal.mockReset().mockResolvedValue({ app: "iterm", tty: "/dev/ttys007" });
    raiseSession.mockReset().mockResolvedValue(undefined);
  });

  it("raises the terminal of a claude session", async () => {
    const res = await post({ action: "raise", pid: 4242 });

    expect(res.status).toBe(200);
    expect(isClaudeProcess).toHaveBeenCalledWith(4242);
    expect(resolveTerminal).toHaveBeenCalledWith(4242);
    expect(raiseSession).toHaveBeenCalledWith({ app: "iterm", tty: "/dev/ttys007" });
  });

  it("rejects a missing, zero, negative, fractional or non-number pid", async () => {
    for (const pid of [undefined, 0, -1, 1.5, "4242", null]) {
      expect((await post({ action: "raise", pid })).status).toBe(400);
    }
    expect(isClaudeProcess).not.toHaveBeenCalled();
    expect(raiseSession).not.toHaveBeenCalled();
  });

  it("refuses a pid that is not a claude process", async () => {
    isClaudeProcess.mockResolvedValue(false);

    expect((await post({ action: "raise", pid: 4242 })).status).toBe(403);
    expect(resolveTerminal).not.toHaveBeenCalled();
    expect(raiseSession).not.toHaveBeenCalled();
  });
});
