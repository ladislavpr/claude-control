import { execFile } from "child_process";
import { stat } from "fs/promises";
import { dirname } from "path";
import { promisify } from "util";
import { GIT_TIMEOUT_MS } from "./constants";
import { GitSummary } from "./types";

const execFileAsync = promisify(execFile);

async function gitCommand(args: string[], cwd: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync("git", args, {
      cwd,
      timeout: GIT_TIMEOUT_MS,
    });
    return stdout.trim();
  } catch {
    return "";
  }
}

export async function getGitBranch(cwd: string): Promise<string | null> {
  const branch = await gitCommand(["rev-parse", "--abbrev-ref", "HEAD"], cwd);
  return branch || null;
}

const repoRootCache = new Map<string, string | null>();

/**
 * The root of the git repo (or worktree) containing a directory, or null. The directory may no
 * longer exist (a session can delete what it created): the nearest existing parent is asked.
 * Cached: a directory does not move between repos.
 */
export async function getRepoRoot(dir: string): Promise<string | null> {
  let existing = dir;
  while (!(await stat(existing).catch(() => null))?.isDirectory()) {
    const parent = dirname(existing);
    if (parent === existing) return null;
    existing = parent;
  }
  if (repoRootCache.has(existing)) return repoRootCache.get(existing) ?? null;
  try {
    const { stdout } = await execFileAsync("git", ["rev-parse", "--show-toplevel"], {
      cwd: existing,
      timeout: GIT_TIMEOUT_MS,
    });
    repoRootCache.set(existing, stdout.trim() || null);
  } catch (error) {
    // Remember "not a git repository" (exit 128), but not a timeout or a missing git: ask again.
    if ((error as { code?: unknown }).code === 128) repoRootCache.set(existing, null);
  }
  return repoRootCache.get(existing) ?? null;
}

export async function getGitSummary(cwd: string): Promise<GitSummary | null> {
  const [branch, porcelain, shortStat] = await Promise.all([
    gitCommand(["rev-parse", "--abbrev-ref", "HEAD"], cwd),
    gitCommand(["status", "--porcelain"], cwd),
    gitCommand(["diff", "--shortstat"], cwd),
  ]);

  if (!branch) return null;

  const lines = porcelain.split("\n").filter(Boolean);
  const untrackedFiles = lines.filter((l) => l.startsWith("??")).length;
  const changedFiles = lines.filter((l) => !l.startsWith("??")).length;

  let additions = 0;
  let deletions = 0;
  const statMatch = shortStat.match(/(\d+) insertion/);
  const delMatch = shortStat.match(/(\d+) deletion/);
  if (statMatch) additions = parseInt(statMatch[1], 10);
  if (delMatch) deletions = parseInt(delMatch[1], 10);

  return {
    branch,
    changedFiles,
    additions,
    deletions,
    untrackedFiles,
    shortStat: shortStat || "clean",
  };
}

export async function getGitDiff(cwd: string): Promise<string | null> {
  const diff = await gitCommand(["diff", "--stat"], cwd);
  return diff || null;
}

// Cache: branch → { url, timestamp }
const prUrlCache = new Map<string, { url: string | null; ts: number }>();
const PR_URL_TTL_MS = 60_000; // 60s for known PR URLs
const PR_URL_NULL_TTL_MS = 30_000; // 30s for "no PR" results

export async function getPrUrl(cwd: string, branch: string): Promise<string | null> {
  const cacheKey = `${cwd}::${branch}`;
  const now = Date.now();
  for (const [key, entry] of prUrlCache) {
    const ttl = entry.url ? PR_URL_TTL_MS : PR_URL_NULL_TTL_MS;
    if (now - entry.ts >= ttl) prUrlCache.delete(key);
  }

  const cached = prUrlCache.get(cacheKey);
  if (cached) return cached.url;

  // Overlapping polls (and sessions in the same repo) share one `gh` call per branch.
  const running = prUrlInflight.get(cacheKey);
  if (running) return running;
  const lookup = lookUpPrUrl(cwd, branch, cacheKey).finally(() => prUrlInflight.delete(cacheKey));
  prUrlInflight.set(cacheKey, lookup);
  return lookup;
}

const prUrlInflight = new Map<string, Promise<string | null>>();

async function lookUpPrUrl(cwd: string, branch: string, cacheKey: string): Promise<string | null> {
  try {
    // Use `gh pr list --head` instead of `gh pr view` because the latter
    // interprets numeric branch names (e.g. "36") as PR numbers.
    // `--state all` so merged/closed PRs still surface their status badge.
    const { stdout } = await execFileAsync(
      "gh",
      ["pr", "list", "--head", branch, "--json", "url", "--jq", ".[0].url", "--state", "all", "--limit", "1"],
      { cwd, timeout: 5000 },
    );
    const url = stdout.trim() || null;
    prUrlCache.set(cacheKey, { url, ts: Date.now() });
    return url;
  } catch {
    prUrlCache.set(cacheKey, { url: null, ts: Date.now() });
    return null;
  }
}

export async function getMainWorktreePath(cwd: string): Promise<string | null> {
  const output = await gitCommand(["worktree", "list", "--porcelain"], cwd);
  if (!output) return null;
  // First "worktree" line is always the main worktree
  const match = output.match(/^worktree (.+)$/m);
  return match ? match[1] : null;
}
