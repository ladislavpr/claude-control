import { execFile } from "child_process";
import { stat } from "fs/promises";
import { dirname, join } from "path";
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
    // No index refresh (and so no .git/index.lock), which could fail a session's own git commit.
    gitCommand(["--no-optional-locks", "status", "--porcelain"], cwd),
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

/** The latest pull request whose head is a branch. */
export interface BranchPr {
  url: string;
  state: "OPEN" | "MERGED" | "CLOSED";
  /** The commit the PR's head points to on GitHub. */
  headOid: string;
}

// Cache: repo + branch → { pr, timestamp }
const branchPrCache = new Map<string, { pr: BranchPr | null; ts: number }>();
const PR_URL_TTL_MS = 60_000; // 60s for known PRs
const PR_URL_NULL_TTL_MS = 30_000; // 30s for "no PR" results

export async function getBranchPr(cwd: string, branch: string): Promise<BranchPr | null> {
  const cacheKey = `${cwd}::${branch}`;
  const now = Date.now();
  for (const [key, entry] of branchPrCache) {
    const ttl = entry.pr ? PR_URL_TTL_MS : PR_URL_NULL_TTL_MS;
    if (now - entry.ts >= ttl) branchPrCache.delete(key);
  }

  const cached = branchPrCache.get(cacheKey);
  if (cached) return cached.pr;

  // Overlapping polls (and sessions in the same repo) share one `gh` call per branch.
  const running = branchPrInflight.get(cacheKey);
  if (running) return running;
  const lookup = lookUpBranchPr(cwd, branch, cacheKey).finally(() => branchPrInflight.delete(cacheKey));
  branchPrInflight.set(cacheKey, lookup);
  return lookup;
}

const branchPrInflight = new Map<string, Promise<BranchPr | null>>();

async function lookUpBranchPr(cwd: string, branch: string, cacheKey: string): Promise<BranchPr | null> {
  try {
    // Use `gh pr list --head` instead of `gh pr view` because the latter
    // interprets numeric branch names (e.g. "36") as PR numbers.
    // `--state all` so merged/closed PRs still surface their status badge.
    const { stdout } = await execFileAsync(
      "gh",
      ["pr", "list", "--head", branch, "--json", "url,state,headRefOid", "--state", "all", "--limit", "1"],
      { cwd, timeout: 5000 },
    );
    const [found] = JSON.parse(stdout) as { url: string; state: BranchPr["state"]; headRefOid: string }[];
    const pr = found ? { url: found.url, state: found.state, headOid: found.headRefOid } : null;
    branchPrCache.set(cacheKey, { pr, ts: Date.now() });
    return pr;
  } catch {
    branchPrCache.set(cacheKey, { pr: null, ts: Date.now() });
    return null;
  }
}

/**
 * How many commits of `branch` are not in `ref` (`git rev-list --count ref..branch`), or null when
 * git cannot tell (a ref missing locally, e.g. a PR head pushed from another clone).
 */
export async function countCommitsNotIn(cwd: string, branch: string, ref: string): Promise<number | null> {
  const count = await gitCommand(["rev-list", "--count", `${ref}..${branch}`], cwd);
  return count === "" ? null : Number(count);
}

export async function getMainWorktreePath(cwd: string): Promise<string | null> {
  const output = await gitCommand(["worktree", "list", "--porcelain"], cwd);
  if (!output) return null;
  // First "worktree" line is always the main worktree
  const match = output.match(/^worktree (.+)$/m);
  return match ? match[1] : null;
}

/**
 * The uncommitted changes of a repo (modified, staged or untracked files) as absolute paths, or
 * null when git fails. An untracked directory is one entry ending in "/", as git lists it.
 * `root` is the repo's (or worktree's) top-level directory.
 */
export async function getChangedFiles(root: string): Promise<string[] | null> {
  try {
    // -z: raw paths (no quoting) and NUL-separated; status lines start with a space, so no trim.
    // --no-optional-locks: polling must not take .git/index.lock from a session's own git calls.
    const { stdout } = await execFileAsync("git", ["--no-optional-locks", "status", "--porcelain", "-z"], {
      cwd: root,
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: 16 * 1024 * 1024,
    });
    const entries = stdout.split("\0");
    const files: string[] = [];
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (entry.length < 4) continue;
      files.push(join(root, entry.slice(3)));
      // A rename or copy (staged or not) is followed by the path it came from.
      if (/[RC]/.test(entry.slice(0, 2))) i++;
    }
    return files;
  } catch {
    return null;
  }
}
