import { relative } from "path";
import { getChangedFiles } from "./git-info";
import type { RepoChanges, RepoRef } from "./types";

/** Sessions are polled every couple of seconds; a short cache spares repeated `git status`. */
const STATUS_TTL_MS = 5_000;
const statusCache = new Map<string, { files: string[] | null; at: number }>();
const statusInflight = new Map<string, Promise<string[] | null>>();

/** One `git status` per repo at a time, shared by the sessions working in it. */
function changedFiles(root: string): Promise<string[] | null> {
  const cached = statusCache.get(root);
  if (cached && Date.now() - cached.at < STATUS_TTL_MS) return Promise.resolve(cached.files);
  const running = statusInflight.get(root);
  if (running) return running;
  const lookup = getChangedFiles(root)
    .then((files) => {
      statusCache.set(root, { files, at: Date.now() });
      return files;
    })
    .finally(() => statusInflight.delete(root));
  statusInflight.set(root, lookup);
  return lookup;
}

/**
 * The uncommitted changes in the repos a session works in, split into the files the session
 * edited itself and the rest (another session's work in the same checkout, generated files…).
 * Only repos with changes are listed.
 */
export async function resolveUncommitted(repos: RepoRef[], editedFiles: string[]): Promise<RepoChanges[]> {
  const edited = new Set(editedFiles);
  const results = await Promise.all(
    repos.map(async (repo): Promise<RepoChanges | null> => {
      const files = await changedFiles(repo.path);
      if (!files || files.length === 0) return null;
      const own = files.filter((f) => edited.has(f));
      return {
        ...repo,
        ownFiles: own.map((f) => relative(repo.path, f)),
        otherFiles: files.length - own.length,
      };
    }),
  );
  return results.filter((r): r is RepoChanges => r !== null);
}
