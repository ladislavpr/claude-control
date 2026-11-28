import { existsSync, mkdtempSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, describe, expect, it } from "vitest";
import apiConstants from "../../electron/api-constants.json";
import { checkApiRequest, getExpectedToken } from "./api-guard";

const valid = {
  host: "127.0.0.1:3200",
  origin: "http://127.0.0.1:3200",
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

  it("rejects localhost, which the app never uses and its cookie does not cover", () => {
    expect(checkApiRequest({ ...valid, host: "localhost:3200", origin: null })?.status).toBe(403);
    expect(checkApiRequest({ ...valid, origin: "http://localhost:3200" })?.status).toBe(403);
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

describe("getExpectedToken", () => {
  const slot = Symbol.for(apiConstants.tokenGlobalKey);
  const holder = globalThis as { [key: symbol]: string | undefined };

  afterEach(() => {
    delete holder[slot];
    delete process.env[apiConstants.devTokenFileEnv];
  });

  it("returns the token the packaged server-entry put in the global slot", () => {
    holder[slot] = "from-parent-port";

    expect(getExpectedToken()).toBe("from-parent-port");
  });

  it("takes the dev token from its file, then deletes the file and the env var naming it", () => {
    const dir = mkdtempSync(join(tmpdir(), "cc-token-"));
    const file = join(dir, "token");
    writeFileSync(file, "dev-token\n", { mode: 0o600 });
    process.env[apiConstants.devTokenFileEnv] = file;

    expect(getExpectedToken()).toBe("dev-token");
    expect(existsSync(dir)).toBe(false);
    expect(process.env[apiConstants.devTokenFileEnv]).toBeUndefined();
    expect(Object.values(process.env)).not.toContain("dev-token");
    expect(getExpectedToken()).toBe("dev-token");
  });

  it("returns undefined when no token was handed over", () => {
    expect(getExpectedToken()).toBeUndefined();
  });
});
