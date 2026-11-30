import { realpath, stat } from "fs/promises";
import { basename, dirname, join, relative } from "path";
import { getChangedFiles } from "./git-info";
import type { RepoChanges, RepoRef } from "./types";

/** Sessions are polled every couple of seconds; a short cache spares repeated `git status`. */
const STATUS_TTL_MS = 5_000;
/**
 * A file changed later than this after the session's last edit of it was changed by someone else
 * since (another session, the user): the uncommitted change is no longer the session's own.
 */
const EDIT_SLACK_MS = 2_000;
/** Control characters: a file name with one is never put into a prompt typed into a terminal. */
const UNSAFE_NAME = /[\u0000-\u001f\u007f]/;

const statusCache = new Map<string, { entries: string[] | null; at: number }>();
const statusInflight = new Map<string, Promise<string[] | null>>();
/** Directory as the model wrote it → its real path (symlinks resolved, as git reports roots). */
const realDirs = new Map<string, string>();

/** One `git status` per repo at a time, shared by the sessions working in it. */
function changedEntries(root: string): Promise<string[] | null> {
  const cached = statusCache.get(root);
  if (cached && Date.now() - cached.at < STATUS_TTL_MS) return Promise.resolve(cached.entries);
  const running = statusInflight.get(root);
  if (running) return running;
  const lookup = getChangedFiles(root)
    .then((entries) => {
      statusCache.set(root, { entries, at: Date.now() });
      return entries;
    })
    .finally(() => statusInflight.delete(root));
  statusInflight.set(root, lookup);
  return lookup;
}

/** The file's path with its directory's symlinks resolved, or null when the directory is gone. */
async function realFile(path: string): Promise<string | null> {
  const dir = dirname(path);
  let real = realDirs.get(dir);
  if (real === undefined) {
    const resolved = await realpath(dir).catch(() => null);
    if (resolved === null) return null;
    realDirs.set(dir, resolved);
    real = resolved;
  }
  return join(real, basename(path));
}

/** Whether nobody changed the file after the session's last edit of it. */
async function unchangedSince(path: string, editedAt: number): Promise<boolean> {
  const info = await stat(path).catch(() => null);
  return info !== null && info.mtimeMs <= editedAt + EDIT_SLACK_MS;
}

/**
 * The uncommitted changes in the repos a session works in, split into the session's own (files
 * it edited, unchanged since) and the rest (another session's work in the same checkout, files
 * its commands generated…). Only repos with changes are listed.
 */
export async function resolveUncommitted(
  repos: RepoRef[],
  editedFiles: { path: string; at: number }[],
): Promise<RepoChanges[]> {
  const edited = (
    await Promise.all(editedFiles.map(async ({ path, at }) => ({ real: await realFile(path), at })))
  ).filter((e): e is { real: string; at: number } => e.real !== null && !UNSAFE_NAME.test(e.real));

  const results = await Promise.all(
    repos.map(async (repo): Promise<RepoChanges | null> => {
      const entries = await changedEntries(repo.path);
      if (!entries || entries.length === 0) return null;
      const ownFiles: string[] = [];
      const claimed = new Set<string>();
      // The repo's path goes into the commit prompt too.
      for (const { real, at } of UNSAFE_NAME.test(repo.path) ? [] : edited) {
        // An untracked directory is one entry ("dir/"): a file the session created in it counts.
        const entry = entries.find((e) => e === real || (e.endsWith("/") && real.startsWith(e)));
        if (!entry || !(await unchangedSince(real, at))) continue;
        ownFiles.push(relative(repo.path, real));
        claimed.add(entry);
      }
      return { ...repo, ownFiles, otherFiles: entries.filter((e) => !claimed.has(e)).length };
    }),
  );
  return results.filter((r): r is RepoChanges => r !== null);
}
