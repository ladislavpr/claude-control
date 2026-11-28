import { describe, expect, it } from "vitest";
import { isValidKeystroke, isValidScreenIndex, isWebUrl } from "./action-validation";

describe("isValidKeystroke", () => {
  it("accepts the named keys and single letters or digits", () => {
    for (const key of ["return", "escape", "up", "down", "tab", "space", "y", "N", "1"]) {
      expect(isValidKeystroke(key)).toBe(true);
    }
  });

  it("rejects AppleScript break-outs, longer text and non-strings", () => {
    expect(isValidKeystroke('\\" & (do shell script "id") --')).toBe(false);
    expect(isValidKeystroke('"')).toBe(false);
    expect(isValidKeystroke("yes")).toBe(false);
    expect(isValidKeystroke("")).toBe(false);
    expect(isValidKeystroke(13)).toBe(false);
  });
});

describe("isValidScreenIndex", () => {
  it("accepts small non-negative integers", () => {
    expect(isValidScreenIndex(0)).toBe(true);
    expect(isValidScreenIndex(2)).toBe(true);
    expect(isValidScreenIndex(16)).toBe(true);
  });

  it("rejects AppleScript smuggled in as a string", () => {
    expect(isValidScreenIndex('0 then\ndo shell script "touch /tmp/pwned"\nif 0')).toBe(false);
    expect(isValidScreenIndex("1")).toBe(false);
  });

  it("rejects negative, fractional, huge and non-finite numbers", () => {
    expect(isValidScreenIndex(-1)).toBe(false);
    expect(isValidScreenIndex(1.5)).toBe(false);
    expect(isValidScreenIndex(17)).toBe(false);
    expect(isValidScreenIndex(Number.NaN)).toBe(false);
    expect(isValidScreenIndex(Number.POSITIVE_INFINITY)).toBe(false);
  });
});

describe("isWebUrl", () => {
  it("accepts http and https links", () => {
    expect(isWebUrl("https://github.com/owner/repo/pull/1")).toBe(true);
    expect(isWebUrl("http://localhost:4200/")).toBe(true);
  });

  it("rejects other schemes and non-URLs", () => {
    expect(isWebUrl("file:///Applications/Calculator.app")).toBe(false);
    expect(isWebUrl("vscode://file/etc/passwd")).toBe(false);
    expect(isWebUrl("javascript:alert(1)")).toBe(false);
    expect(isWebUrl("/Applications/Calculator.app")).toBe(false);
    expect(isWebUrl(42)).toBe(false);
  });
});
