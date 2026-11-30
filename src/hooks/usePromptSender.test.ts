import { describe, expect, it } from "vitest";
import { claimSession, SESSION_LOCK_MS } from "./usePromptSender";

describe("claimSession", () => {
  it("lets one prompt at a time reach a session, across all its buttons", () => {
    expect(claimSession(101, 1_000)).toBe(true);
    expect(claimSession(101, 1_000 + SESSION_LOCK_MS - 1)).toBe(false);
    expect(claimSession(101, 1_000 + SESSION_LOCK_MS)).toBe(true);
  });

  it("locks each session on its own", () => {
    expect(claimSession(201, 1_000)).toBe(true);
    expect(claimSession(202, 1_000)).toBe(true);
  });
});
