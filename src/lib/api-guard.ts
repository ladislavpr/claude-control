import { timingSafeEqual } from "crypto";
import { readFileSync, rmSync } from "fs";
import { dirname } from "path";
import apiConstants from "../../electron/api-constants.json";

/** Cookie the Electron shell sets on its own session; holds the per-launch API token. */
export const TOKEN_COOKIE = apiConstants.tokenCookie;

// The cookie exists only for this exact origin, so nothing else can legitimately reach the API.
const ALLOWED_HOST = `${apiConstants.host}:${apiConstants.port}`;
const ALLOWED_ORIGIN = `http://${ALLOWED_HOST}`;

/** Global slot holding the token. Never process.env: spawned children would inherit it. */
const TOKEN_SLOT = Symbol.for(apiConstants.tokenGlobalKey);
type TokenHolder = { [TOKEN_SLOT]?: string };

/**
 * The per-launch API token. The packaged app's server-entry.js puts it in the global slot.
 * In dev, Electron writes it to a private temp file instead (`next dev` has no other private
 * channel); the first call reads that file, deletes it and drops the env var naming it.
 * @returns The token, or undefined when none was handed over
 */
export function getExpectedToken(): string | undefined {
  const holder = globalThis as TokenHolder;
  const tokenFile = process.env[apiConstants.devTokenFileEnv];
  if (holder[TOKEN_SLOT] === undefined && tokenFile) {
    delete process.env[apiConstants.devTokenFileEnv];
    try {
      holder[TOKEN_SLOT] = readFileSync(tokenFile, "utf-8").trim() || undefined;
    } finally {
      rmSync(dirname(tokenFile), { recursive: true, force: true });
    }
  }
  return holder[TOKEN_SLOT];
}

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
  if (host !== ALLOWED_HOST) {
    return { status: 403, error: "Forbidden: unexpected Host" };
  }
  if (origin && origin !== ALLOWED_ORIGIN) {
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
