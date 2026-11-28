import { beforeEach, describe, expect, it, vi } from "vitest";

const discoverSessions = vi.fn();
const summarizeSession = vi.fn();
vi.mock("@/lib/discovery", () => ({ discoverSessions }));
vi.mock("@/lib/session-summary", () => ({ summarizeSession, pruneSummaryCache: vi.fn() }));

const { POST } = await import("./route");

const post = (body: string) =>
  POST(new Request("http://127.0.0.1:3200/api/sessions/summaries", { method: "POST", body }));

describe("POST /api/sessions/summaries", () => {
  beforeEach(() => {
    discoverSessions.mockReset().mockResolvedValue([{ id: "a" }, { id: "b" }, { id: "hidden" }]);
    summarizeSession.mockReset().mockImplementation(async (s: { id: string }) => ({ phase: "done", text: s.id }));
  });

  it("rejects a missing, malformed, empty or oversized ids list without summarizing anything", async () => {
    for (const body of [
      "",
      "not json",
      "{}",
      '{"ids":[]}',
      '{"ids":"a"}',
      '{"ids":[1]}',
      JSON.stringify({ ids: Array(201).fill("a") }),
    ]) {
      expect((await post(body)).status).toBe(400);
    }
    expect(discoverSessions).not.toHaveBeenCalled();
    expect(summarizeSession).not.toHaveBeenCalled();
  });

  it("summarizes only the requested sessions that discovery knows, once each", async () => {
    const res = await post(JSON.stringify({ ids: ["a", "b", "a", "unknown"] }));

    expect(res.status).toBe(200);
    expect(Object.keys((await res.json()).summaries).sort()).toEqual(["a", "b"]);
    expect(summarizeSession).toHaveBeenCalledTimes(2);
  });

  it("reports a per-session failure as an error entry", async () => {
    summarizeSession.mockRejectedValueOnce(new Error("claude -p timed out"));

    const { summaries } = await (await post(JSON.stringify({ ids: ["a"] }))).json();

    expect(summaries.a).toEqual({ error: "claude -p timed out" });
  });

  it("answers 500 when discovery fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    discoverSessions.mockRejectedValueOnce(new Error("ps failed"));

    expect((await post(JSON.stringify({ ids: ["a"] }))).status).toBe(500);
  });
});
