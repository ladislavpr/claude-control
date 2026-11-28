import { spawn } from "child_process";
import { tmpdir } from "os";

/**
 * Env vars Claude Code sets in its own sessions. A `claude` child that inherits them (e.g. when
 * the app was started from a Claude Code terminal) refuses to start as a nested session.
 */
const NESTING_ENV = ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT"];
const KILL_GRACE_MS = 5_000;

/** PIDs of `claude -p` runs this app started, so discovery does not list them as sessions. */
export const claudeRunPids = new Set<number>();

export interface PrintRunOptions {
  /** Arguments after `claude`, e.g. `["-p", "--model", "haiku", ...]`. */
  args: string[];
  /** Written to stdin; never put it in args, which `ps` shows to every process. */
  input: string;
  timeoutMs: number;
  /** The CLI to run; tests pass a fake script. */
  bin?: string;
}

/** The parts of `claude -p --output-format json` output this app uses. */
export interface PrintRunResult {
  result: string;
  structuredOutput: unknown;
}

/**
 * Run `claude` in print mode from the temp directory (no project CLAUDE.md applies) and parse its
 * JSON output. Rejects on a spawn failure, a timeout (SIGTERM, then SIGKILL), a non-JSON output
 * or an `is_error` result.
 */
export function runClaudePrint({ args, input, timeoutMs, bin = "claude" }: PrintRunOptions): Promise<PrintRunResult> {
  return new Promise((resolve, reject) => {
    const env = { ...process.env };
    for (const name of NESTING_ENV) delete env[name];
    const child = spawn(bin, args, { cwd: tmpdir(), env, stdio: ["pipe", "pipe", "pipe"] });
    if (child.pid) claudeRunPids.add(child.pid);

    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (error: Error | null, value?: PrintRunResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(value!);
    };

    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), KILL_GRACE_MS).unref();
      finish(new Error("claude -p timed out"));
    }, timeoutMs);

    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    // EPIPE when claude never started or exits before reading all input; 'error'/'close' report it.
    child.stdin.on("error", () => {});
    child.on("error", (error) => finish(error));
    child.on("close", (code) => {
      if (child.pid) claudeRunPids.delete(child.pid);
      let output: { is_error?: boolean; result?: unknown; structured_output?: unknown };
      try {
        output = JSON.parse(stdout);
      } catch {
        finish(new Error(`claude -p exited with ${code}: ${stderr.trim().slice(0, 200) || "no output"}`));
        return;
      }
      if (output.is_error || typeof output.result !== "string") {
        finish(new Error(`claude -p failed: ${String(output.result ?? "no result").slice(0, 200)}`));
        return;
      }
      finish(null, { result: output.result, structuredOutput: output.structured_output });
    });

    child.stdin.end(input);
  });
}

/**
 * Limit how many async jobs run at once. A finishing job hands its slot straight to the next
 * waiter (FIFO), so no caller can slip in between and exceed the limit.
 * @param max - Jobs allowed at the same time
 */
export function createLimiter(max: number) {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async function withSlot<T>(fn: () => Promise<T>): Promise<T> {
    if (running < max) running++;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      return await fn();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else running--;
    }
  };
}
