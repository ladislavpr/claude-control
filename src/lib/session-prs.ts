import { basename } from "path";
import { getGitBranch, getPrUrl, getRepoRoot } from "./git-info";
import type { SessionWork } from "./session-work";
import type { RepoRef } from "./types";

const MAX_REPOS = 4;
const MAX_PRS = 3;
/** Branches that are never a pull request's head. */
const BASE_BRANCHES = new Set(["main", "master", "HEAD", "develop", "development"]);
/** Sessions are polled every couple of seconds; a checked-out branch rarely changes faster. */
const BRANCH_TTL_MS = 5_000;

const branchCache = new Map<string, { branch: string | null; at: number }>();

async function currentBranch(root: string): Promise<string | null> {
  const cached = branchCache.get(root);
  if (cached && Date.now() - cached.at < BRANCH_TTL_MS) return cached.branch;
  const branch = await getGitBranch(root);
  branchCache.set(root, { branch, at: Date.now() });
  return branch;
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
 * The session's pull requests and the repos it works in besides its own directory's:
 * - the PR of the branch it works on in each repo it changed, then PRs it opened earlier;
 * - a session that changed nothing falls back to the PR of its own directory's branch. (When it
 *   did change something, that branch may be unrelated work, e.g. another session's.)
 */
export async function resolveSessionPrs(
  work: SessionWork | null,
  cwd: string,
  cwdBranch: string | null,
): Promise<{ prUrls: string[]; otherRepos: RepoRef[] }> {
  const cwdRoot = await getRepoRoot(cwd);
  const repos = work ? await workRepos(work, cwdRoot, cwdBranch) : [];
  const created = work?.createdPrUrls ?? [];

  const lookups = repos.length > 0 || created.length > 0 ? repos : [{ path: cwd, branch: cwdBranch }];
  const branchPrs = await Promise.all(
    lookups.map(({ path, branch }) => (branch && !BASE_BRANCHES.has(branch) ? getPrUrl(path, branch) : null)),
  );

  const prUrls: string[] = [];
  for (const url of [...branchPrs, ...created]) {
    if (url && !prUrls.includes(url) && prUrls.length < MAX_PRS) prUrls.push(url);
  }
  return { prUrls, otherRepos: repos.filter((r) => r.path !== cwdRoot) };
}
