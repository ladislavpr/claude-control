import { describe, expect, it } from "vitest";
import { checkApiRequest } from "./api-guard";

const valid = {
  host: "localhost:3200",
  origin: "http://localhost:3200",
  token: "secret-token",
  expectedToken: "secret-token",
};

describe("checkApiRequest", () => {
  it("accepts a same-origin request with the right token", () => {
    expect(checkApiRequest(valid)).toBeNull();
  });

  it("accepts a request without Origin (same-origin GET) when the token matches", () => {
    expect(checkApiRequest({ ...valid, origin: null })).toBeNull();
  });

  it("accepts 127.0.0.1 as host and origin", () => {
    expect(checkApiRequest({ ...valid, host: "127.0.0.1:3200", origin: "http://127.0.0.1:3200" })).toBeNull();
  });

  it("rejects a local process that has no token, such as curl", () => {
    expect(checkApiRequest({ ...valid, origin: null, token: undefined })).toEqual({
      status: 401,
      error: "Unauthorized",
    });
  });

  it("rejects a wrong token, including one of a different length", () => {
    expect(checkApiRequest({ ...valid, token: "secret-tokeX" })?.status).toBe(401);
    expect(checkApiRequest({ ...valid, token: "secret" })?.status).toBe(401);
  });

  it("rejects a DNS-rebound request whose Host names another domain", () => {
    expect(checkApiRequest({ ...valid, host: "attacker.example:3200", origin: null })?.status).toBe(403);
  });

  it("rejects a missing Host", () => {
    expect(checkApiRequest({ ...valid, host: null })?.status).toBe(403);
  });

  it("rejects a cross-origin request even with the right token", () => {
    expect(checkApiRequest({ ...valid, origin: "https://evil.example" })?.status).toBe(403);
    expect(checkApiRequest({ ...valid, origin: "null" })?.status).toBe(403);
  });

  it("fails closed when no token is configured", () => {
    expect(checkApiRequest({ ...valid, expectedToken: undefined })?.status).toBe(503);
    expect(checkApiRequest({ ...valid, token: undefined, expectedToken: "" })?.status).toBe(503);
  });
});
