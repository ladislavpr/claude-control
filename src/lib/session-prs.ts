import { basename } from "path";
import { type BranchPr, countCommitsNotIn, getBranchPr, getGitBranch, getRepoRoot } from "./git-info";
import type { SessionWork } from "./session-work";
import type { RepoRef } from "./types";

const MAX_REPOS = 4;
/** A sanity bound: every PR costs two `gh` calls per status poll (merged and closed ones less often). */
const MAX_PRS = 12;
/** Branches that are never a pull request's head. */
const BASE_BRANCHES = new Set(["main", "master", "HEAD", "develop", "development"]);
/** Where a branch without a PR is compared to, in order: the remote's default branch first. */
const BASE_REFS = ["origin/HEAD", "origin/main", "origin/master"];
/** Sessions are polled every couple of seconds; a checked-out branch rarely changes faster. */
const BRANCH_TTL_MS = 5_000;

const branchCache = new Map<string, { branch: string | null; at: number }>();
const commitsCache = new Map<string, { count: number | null; at: number }>();

async function currentBranch(root: string): Promise<string | null> {
  const cached = branchCache.get(root);
  if (cached && Date.now() - cached.at < BRANCH_TTL_MS) return cached.branch;
  const branch = await getGitBranch(root);
  branchCache.set(root, { branch, at: Date.now() });
  return branch;
}

/**
 * How many commits of the branch no open PR contains: the ones after the head of its latest PR
 * (unpushed to an open PR, or added after a merged or closed one), else the ones not on the base
 * branch. Null when git cannot tell.
 */
async function commitsWithoutOpenPr(path: string, branch: string, pr: BranchPr | null): Promise<number | null> {
  const key = `${path}\0${branch}\0${pr?.headOid ?? ""}`;
  const cached = commitsCache.get(key);
  if (cached && Date.now() - cached.at < BRANCH_TTL_MS) return cached.count;
  let count: number | null = null;
  for (const ref of pr ? [pr.headOid] : BASE_REFS) {
    count = await countCommitsNotIn(path, branch, ref);
    if (count !== null) break;
  }
  commitsCache.set(key, { count, at: Date.now() });
  return count;
}

/** The repos the session worked in, most recent first, each with the branch it worked on. */
async function workRepos(work: SessionWork, cwdRoot: string | null, cwdBranch: string | null): Promise<RepoRef[]> {
  const repos: RepoRef[] = [];
  for (const { dir, branch } of work.dirs) {
    if (repos.length >= MAX_REPOS) break;
    // Directories are newest first: the first one seen in a repo has the latest work there.
    if (repos.some((r) => dir === r.path || dir.startsWith(`${r.path}/`))) continue;
    const root = await getRepoRoot(dir);
    if (!root || repos.some((r) => r.path === root)) continue;
    repos.push({ path: root, name: basename(root), branch });
  }
  // Where the latest work was an edit (not a commit or push that reported its branch), the
  // session works on the branch checked out now.
  return Promise.all(
    repos.map(async (repo) => ({
      ...repo,
      branch: repo.branch ?? (repo.path === cwdRoot ? cwdBranch : await currentBranch(repo.path)),
    })),
  );
}

/**
 * The session's pull requests, the repos it works in besides its own directory's (whose root is
 * `cwdRoot`), and the branches with commits no open PR contains (a PR to open, or commits to push):
 * - the PR of the branch it works on in each repo it changed, then PRs it opened earlier;
 * - a session that changed nothing falls back to its own directory's branch. (When it did change
 *   something, that branch may be unrelated work, e.g. another session's.)
 */
export async function resolveSessionPrs(
  work: SessionWork | null,
  cwd: string,
  cwdBranch: string | null,
): Promise<{ prUrls: string[]; otherRepos: RepoRef[]; unsubmittedBranches: RepoRef[]; cwdRoot: string | null }> {
  const cwdRoot = await getRepoRoot(cwd);
  const repos = work ? await workRepos(work, cwdRoot, cwdBranch) : [];
  const created = work?.createdPrUrls ?? [];

  const lookups: RepoRef[] =
    repos.length > 0 || created.length > 0
      ? repos
      : [{ path: cwdRoot ?? cwd, name: basename(cwdRoot ?? cwd), branch: cwdBranch }];
  const branches = await Promise.all(
    lookups.map(async (repo) => {
      const branch = repo.branch;
      if (!branch || BASE_BRANCHES.has(branch)) return { repo, pr: null, unsubmitted: false };
      const pr = await getBranchPr(repo.path, branch);
      const unsubmitted = ((await commitsWithoutOpenPr(repo.path, branch, pr)) ?? 0) > 0;
      return { repo, pr, unsubmitted };
    }),
  );

  const prUrls: string[] = [];
  for (const url of [...branches.map((b) => b.pr?.url), ...created]) {
    if (url && !prUrls.includes(url) && prUrls.length < MAX_PRS) prUrls.push(url);
  }
  return {
    prUrls,
    otherRepos: repos.filter((r) => r.path !== cwdRoot),
    unsubmittedBranches: branches.filter((b) => b.unsubmitted).map((b) => b.repo),
    cwdRoot,
  };
}
