/**
 * Runs once when the server starts, before it handles any request. Takes over the dev-mode API
 * token right away, so the temp file holding it and the env var naming it are gone before the
 * server spawns any child process.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { getExpectedToken } = await import("@/lib/api-guard");
    getExpectedToken();
  }
}
