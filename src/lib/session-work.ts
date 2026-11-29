import { open, stat } from "fs/promises";
import { homedir } from "os";
import { basename, dirname, isAbsolute, resolve } from "path";
import { StringDecoder } from "string_decoder";
import { getGitBranch, getPrUrl, getRepoRoot } from "./git-info";
import type { RepoRef } from "./types";

/**
 * Where a session actually works, read from its transcript. A session's process stays in the
 * directory it was started in, but the session may change code in other repos (`cd` elsewhere,
 * edit files by absolute path) and open pull requests there.
 */
export interface SessionWork {
  /** Directories the session changed files in or committed from, most recent first. */
  dirs: string[];
  /** Pull requests the session opened with `gh pr create`, most recent first. */
  createdPrUrls: string[];
}

const READ_CHUNK_BYTES = 4 * 1024 * 1024;
const PR_URL = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/g;
const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
/** Commands that change a repo or open a pull request from it. */
const REPO_WORK = /\bgit\s+(?:-C\s+\S+\s+)?(?:commit|push)\b|\bgh\s+pr\s+create\b/;
const PATH_ARG = `("[^"]+"|'[^']+'|[^\\s;&|)]+)`;
const CD = new RegExp(`(?:^|[;&|(]\\s*)cd\\s+${PATH_ARG}`, "g");
const GIT_C = new RegExp(`\\bgit\\s+-C\\s+${PATH_ARG}`, "g");

interface ToolUseBlock {
  type: "tool_use";
  id?: string;
  name?: string;
  input?: { file_path?: unknown; notebook_path?: unknown; command?: unknown };
}
interface ToolResultBlock {
  type: "tool_result";
  tool_use_id?: string;
  content?: unknown;
}
interface TranscriptLine {
  type?: string;
  message?: { content?: unknown };
}

interface ScanState {
  /** Directory → order of its last use. */
  dirs: Map<string, number>;
  createdPrUrls: string[];
  /** Ids of `gh pr create` tool calls whose output is still to come. */
  prCreateIds: Set<string>;
  /** The Bash tool keeps its working directory between calls: the last `cd` target. */
  shellDir: string | null;
  seq: number;
}

function newState(): ScanState {
  return { dirs: new Map(), createdPrUrls: [], prCreateIds: new Set(), shellDir: null, seq: 0 };
}

function lastMatch(command: string, pattern: RegExp): string | null {
  let last: string | null = null;
  for (const m of command.matchAll(pattern)) last = m[1];
  return last;
}

function toAbsolute(path: string, base: string): string {
  const unquoted = path.replace(/^(["'])(.*)\1$/, "$2");
  if (unquoted === "~" || unquoted.startsWith("~/")) return homedir() + unquoted.slice(1);
  return isAbsolute(unquoted) ? unquoted : resolve(base, unquoted);
}

function markDir(state: ScanState, dir: string): void {
  state.dirs.set(dir, ++state.seq);
}

function scanToolUse(state: ScanState, block: ToolUseBlock, cwd: string): void {
  const input = block.input ?? {};
  if (block.name && EDIT_TOOLS.has(block.name)) {
    const file = input.file_path ?? input.notebook_path;
    if (typeof file === "string" && isAbsolute(file)) markDir(state, dirname(file));
    return;
  }
  if (block.name !== "Bash" || typeof input.command !== "string") return;
  const command = input.command;
  const cdTarget = lastMatch(command, CD);
  const runDir = cdTarget ? toAbsolute(cdTarget, state.shellDir ?? cwd) : (state.shellDir ?? cwd);
  if (REPO_WORK.test(command)) {
    const gitDir = lastMatch(command, GIT_C);
    markDir(state, gitDir ? toAbsolute(gitDir, runDir) : runDir);
    if (/\bgh\s+pr\s+create\b/.test(command) && block.id) state.prCreateIds.add(block.id);
  }
  if (cdTarget) state.shellDir = runDir;
}

function scanToolResult(state: ScanState, block: ToolResultBlock): void {
  if (!block.tool_use_id || !state.prCreateIds.delete(block.tool_use_id)) return;
  for (const m of JSON.stringify(block.content ?? "").matchAll(PR_URL)) {
    const i = state.createdPrUrls.indexOf(m[0]);
    if (i >= 0) state.createdPrUrls.splice(i, 1);
    state.createdPrUrls.push(m[0]);
  }
}

/** Fold one transcript line into the scan. Exported for tests. */
export function scanLine(state: ScanState, raw: string, cwd: string): void {
  // Most lines are plain messages: skip them without parsing.
  if (!raw.includes('"tool_use"') && !raw.includes('"tool_result"')) return;
  let line: TranscriptLine;
  try {
    line = JSON.parse(raw);
  } catch {
    return;
  }
  const content = line.message?.content;
  if (!Array.isArray(content)) return;
  for (const block of content as Array<{ type?: string }>) {
    if (block?.type === "tool_use") scanToolUse(state, block as ToolUseBlock, cwd);
    else if (block?.type === "tool_result") scanToolResult(state, block as ToolResultBlock);
  }
}

/** The facts gathered so far, most recent first. Exported for tests. */
export function workOf(state: ScanState): SessionWork {
  return {
    dirs: [...state.dirs.entries()].sort((a, b) => b[1] - a[1]).map(([dir]) => dir),
    createdPrUrls: [...state.createdPrUrls].reverse(),
  };
}

export { newState as newScanState };

interface CacheEntry {
  offset: number;
  decoder: StringDecoder;
  rest: string;
  state: ScanState;
}

const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<SessionWork>>();

/**
 * Read what the session worked on. Only the bytes added since the last call are read: the
 * first call scans the whole transcript once, later polls only the new lines.
 */
export function readSessionWork(jsonlPath: string, cwd: string): Promise<SessionWork> {
  // Overlapping polls share one read, so no part of the file is scanned twice.
  const running = inflight.get(jsonlPath);
  if (running) return running;
  const read = scanNewBytes(jsonlPath, cwd).finally(() => inflight.delete(jsonlPath));
  inflight.set(jsonlPath, read);
  return read;
}

async function scanNewBytes(jsonlPath: string, cwd: string): Promise<SessionWork> {
  const { size } = await stat(jsonlPath);
  let entry = cache.get(jsonlPath);
  if (!entry || size < entry.offset) {
    // New transcript, or one that was rewritten (shorter than what was read): start over.
    entry = { offset: 0, decoder: new StringDecoder("utf8"), rest: "", state: newState() };
    cache.set(jsonlPath, entry);
  }
  if (size > entry.offset) {
    const file = await open(jsonlPath, "r");
    try {
      const buffer = Buffer.alloc(Math.min(READ_CHUNK_BYTES, size - entry.offset));
      while (entry.offset < size) {
        const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, size - entry.offset), entry.offset);
        if (bytesRead === 0) break;
        entry.offset += bytesRead;
        const lines = (entry.rest + entry.decoder.write(buffer.subarray(0, bytesRead))).split("\n");
        entry.rest = lines.pop() ?? "";
        for (const raw of lines) scanLine(entry.state, raw, cwd);
      }
    } finally {
      await file.close();
    }
  }
  return workOf(entry.state);
}

/** Forget transcripts that no live session uses. */
export function pruneSessionWork(livePaths: Set<string>): void {
  for (const path of cache.keys()) {
    if (!livePaths.has(path)) cache.delete(path);
  }
}

const MAX_REPOS = 4;
const MAX_PRS = 3;
/** Branches that are never a pull request's head. */
const BASE_BRANCHES = new Set(["main", "master", "HEAD", "develop", "development"]);

/**
 * The session's pull requests and the repos it works in besides its own directory's:
 * - PRs it opened, then the PR of the checked-out branch in each repo it changed;
 * - a session with no sign of such work falls back to the PR of its own directory's branch.
 */
export async function resolveSessionWork(
  work: SessionWork | null,
  cwd: string,
  cwdBranch: string | null,
): Promise<{ prUrls: string[]; otherRepos: RepoRef[] }> {
  const cwdRoot = await getRepoRoot(cwd);
  const roots: string[] = [];
  for (const dir of work?.dirs ?? []) {
    const root = await getRepoRoot(dir);
    if (root && !roots.includes(root)) roots.push(root);
    if (roots.length >= MAX_REPOS) break;
  }
  const repos: RepoRef[] = await Promise.all(
    roots.map(async (path) => ({
      path,
      name: basename(path),
      branch: path === cwdRoot ? cwdBranch : await getGitBranch(path),
    })),
  );

  const prUrls = [...(work?.createdPrUrls ?? [])];
  const lookups = repos.length > 0 || prUrls.length > 0 ? repos : [{ path: cwd, branch: cwdBranch }];
  for (const { path, branch } of lookups) {
    if (!branch || BASE_BRANCHES.has(branch)) continue;
    const url = await getPrUrl(path, branch);
    if (url && !prUrls.includes(url)) prUrls.push(url);
  }

  return { prUrls: prUrls.slice(0, MAX_PRS), otherRepos: repos.filter((r) => r.path !== cwdRoot) };
}
