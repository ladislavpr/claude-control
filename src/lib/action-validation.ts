/** Highest screen index accepted; far above any real multi-monitor setup. */
const MAX_SCREEN_INDEX = 16;

/**
 * Whether a value can be used as a screen index. The index is interpolated into an
 * AppleScript, so anything but a small non-negative integer must be rejected.
 * @param value - Untrusted value from a request body
 */
export function isValidScreenIndex(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= MAX_SCREEN_INDEX;
}

/** Named keys the terminal adapters map to real key presses. */
const NAMED_KEYS = new Set(["return", "escape", "up", "down", "tab", "space"]);

/**
 * Whether a keystroke may be sent to a terminal: a named key or a single letter or digit.
 * Anything else would reach an AppleScript `keystroke "…"` as arbitrary text.
 * @param value - Untrusted value from a request body
 */
export function isValidKeystroke(value: unknown): value is string {
  return typeof value === "string" && (NAMED_KEYS.has(value) || /^[a-zA-Z0-9]$/.test(value));
}

/**
 * Whether a URL is a plain web link. Other schemes (file:, custom app schemes, …) handed
 * to `open` or a browser could launch programs or open local files.
 * @param value - Untrusted value from a request body
 */
export function isWebUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const { protocol } = new URL(value);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}
