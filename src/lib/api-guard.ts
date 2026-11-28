import { timingSafeEqual } from "crypto";

export const SERVER_PORT = 3200;

/** Cookie the Electron shell sets on its own session; holds the per-launch API token. */
export const TOKEN_COOKIE = "cc_token";

/** Env var the Electron shell hands the per-launch API token to the server through. */
export const TOKEN_ENV = "CLAUDE_CONTROL_TOKEN";

const ALLOWED_HOSTS = new Set([`localhost:${SERVER_PORT}`, `127.0.0.1:${SERVER_PORT}`]);
const ALLOWED_ORIGINS = new Set([`http://localhost:${SERVER_PORT}`, `http://127.0.0.1:${SERVER_PORT}`]);

export interface GuardInput {
  host: string | null;
  origin: string | null;
  token: string | undefined;
  expectedToken: string | undefined;
}

export interface GuardRejection {
  status: number;
  error: string;
}

function tokensMatch(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * Decide whether an API request may run. Every API route can run commands as the user
 * (type into terminals, kill processes, create worktrees), so a request must:
 * - name this server in its Host header (blocks DNS rebinding);
 * - come from this server's origin when the browser sends an Origin (blocks cross-site requests);
 * - carry the per-launch token the Electron shell set as a cookie (blocks other local processes,
 *   such as an agent running `curl`, which have no way to see the cookie).
 *
 * Fails closed: without a configured token, every request is rejected.
 */
export function checkApiRequest({ host, origin, token, expectedToken }: GuardInput): GuardRejection | null {
  if (!host || !ALLOWED_HOSTS.has(host)) {
    return { status: 403, error: "Forbidden: unexpected Host" };
  }
  if (origin && !ALLOWED_ORIGINS.has(origin)) {
    return { status: 403, error: "Forbidden: cross-origin request" };
  }
  if (!expectedToken) {
    return { status: 503, error: "API token not configured; start the app through Electron" };
  }
  if (!token || !tokensMatch(token, expectedToken)) {
    return { status: 401, error: "Unauthorized" };
  }
  return null;
}
