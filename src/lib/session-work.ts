import { open, readdir, stat } from "fs/promises";
import { homedir } from "os";
import { dirname, isAbsolute, join, resolve } from "path";
import { StringDecoder } from "string_decoder";

/**
 * Where a session actually works, read from its transcript. A session's process stays in the
 * directory it was started in, but the session may change code in other repos (`cd` elsewhere,
 * edit files by absolute path) and open pull requests there.
 */
export interface SessionWork {
  /**
   * Directories the session changed files in, or committed / pushed / opened a PR from, most
   * recent first. `branch` is the branch its latest commit or push there reported; null when
   * the latest work there was an edit (or git printed nothing).
   */
  dirs: { dir: string; branch: string | null }[];
  /** Pull requests the session opened with `gh pr create`, most recent first. */
  createdPrUrls: string[];
  /**
   * Files the session changed with its edit tools (absolute paths as the model wrote them), most
   * recent first, each with when its last successful edit finished.
   */
  editedFiles: { path: string; at: number }[];
}

const READ_CHUNK_BYTES = 1024 * 1024;
const PR_URL = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/g;
const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
const PATH_ARG = `("[^"]+"|'[^']+'|[^\\s;&|)]+)`;
/** A `cd` at the start of the command, a line, or after `;`, `&&`, `||`, `|` or `(`. */
const CD = new RegExp(`(?:^|[;&|(\\n]\\s*)cd\\s+${PATH_ARG}`, "g");
/** A commit or push, with the `-C` directory belonging to that git call. */
const GIT_WORK = new RegExp(`\\bgit\\s+(?:-C\\s+${PATH_ARG}\\s+)?(?:commit|push)\\b`, "g");
const PR_CREATE = /\bgh\s+pr\s+create\b/g;
/** `git commit` prints "[branch sha] subject"; `git push` prints "old..new  branch -> branch". */
const COMMIT_BRANCH = /^\[([^\s\]]+)(?: \(root-commit\))? [0-9a-f]{7,40}\]/m;
const PUSH_BRANCH = /^\s*[*+-]?\s*(?:\[new branch\]|[0-9a-f]{7,40}\.\.\.?[0-9a-f]{7,40})\s+(\S+) -> \S+/m;
/** Tool calls whose output is still to come; more than this many means outputs were lost. */
const MAX_PENDING = 50;

interface Block {
  type?: string;
  id?: string;
  name?: string;
  input?: { file_path?: unknown; notebook_path?: unknown; command?: unknown };
  tool_use_id?: string;
  content?: unknown;
  is_error?: boolean;
}
interface TranscriptLine {
  type?: string;
  cwd?: unknown;
  timestamp?: unknown;
  message?: { content?: unknown };
}

interface ScanState {
  /** Directory → when it was last worked in, and the branch git reported then. */
  dirs: Map<string, { at: number; branch: string | null }>;
  /** PR URL → when it was created. */
  createdPrUrls: Map<string, number>;
  /** Edited file → when its last successful edit finished. */
  files: Map<string, number>;
  /** Tool calls (by id) whose output tells a branch, a created PR, or whether an edit happened. */
  pending: Map<string, PendingCall>;
  /** The working directory of the last parsed line, for a line without one. */
  lastCwd: string | null;
  lastAt: number;
}

interface PendingCall {
  dir: string;
  prCreate: boolean;
  /** The file an edit tool call changes, once its output says it succeeded. */
  file?: string;
}

function newState(): ScanState {
  return {
    dirs: new Map(),
    createdPrUrls: new Map(),
    files: new Map(),
    pending: new Map(),
    lastCwd: null,
    lastAt: 0,
  };
}

function toAbsolute(path: string, base: string): string {
  const unquoted = path.replace(/^(["'])(.*)\1$/, "$2");
  if (unquoted === "~" || unquoted.startsWith("~/")) return homedir() + unquoted.slice(1);
  return isAbsolute(unquoted) ? unquoted : resolve(base, unquoted);
}

/** The directory a command part at `index` runs in: the last `cd` before it, else `base`. */
function dirAt(command: string, index: number, base: string): string {
  let dir = base;
  for (const m of command.matchAll(CD)) {
    if ((m.index ?? 0) >= index) break;
    dir = toAbsolute(m[1], dir);
  }
  return dir;
}

function scanToolUse(state: ScanState, block: Block, base: string, at: number): void {
  const input = block.input ?? {};
  if (block.name && EDIT_TOOLS.has(block.name)) {
    const file = input.file_path ?? input.notebook_path;
    if (typeof file === "string" && isAbsolute(file)) {
      state.dirs.set(dirname(file), { at, branch: null });
      // The file counts as edited only once the call succeeds (a rejected or failed edit
      // changes nothing): see scanToolResult.
      if (block.id) awaitOutput(state, block.id, { dir: dirname(file), prCreate: false, file });
    }
    return;
  }
  if (block.name !== "Bash" || typeof input.command !== "string") return;
  const command = input.command;
  let last: PendingCall | null = null;
  for (const m of command.matchAll(GIT_WORK)) {
    const runDir = dirAt(command, m.index ?? 0, base);
    last = { dir: m[1] ? toAbsolute(m[1], runDir) : runDir, prCreate: false };
    state.dirs.set(last.dir, { at, branch: null });
  }
  for (const m of command.matchAll(PR_CREATE)) {
    last = { dir: dirAt(command, m.index ?? 0, base), prCreate: true };
    state.dirs.set(last.dir, { at, branch: state.dirs.get(last.dir)?.branch ?? null });
  }
  if (last && block.id) awaitOutput(state, block.id, last);
}

function awaitOutput(state: ScanState, id: string, call: PendingCall): void {
  if (state.pending.size >= MAX_PENDING) state.pending.clear();
  state.pending.set(id, call);
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part) => (typeof part?.text === "string" ? part.text : "")).join("\n");
}

function scanToolResult(state: ScanState, block: Block, at: number): void {
  const call = block.tool_use_id ? state.pending.get(block.tool_use_id) : undefined;
  if (!call) return;
  state.pending.delete(block.tool_use_id!);
  if (call.file) {
    if (!block.is_error) state.files.set(call.file, at);
    return;
  }
  const output = textOf(block.content);
  if (call.prCreate) {
    for (const m of output.matchAll(PR_URL)) state.createdPrUrls.set(m[0], at);
  }
  const branch = output.match(COMMIT_BRANCH)?.[1] ?? output.match(PUSH_BRANCH)?.[1];
  const entry = state.dirs.get(call.dir);
  if (branch && entry) entry.branch = branch;
}

/** Fold one transcript line into the scan. */
function scanLine(state: ScanState, raw: string, cwd: string): void {
  // Replayed API requests repeat earlier tool calls (and carry no cwd): skip them.
  if (raw.startsWith('{"type":"api-request')) return;
  // Parse only tool calls, and the outputs of the calls we wait for; skip the rest (most of
  // the bytes) without parsing.
  const isCall = raw.includes('"type":"tool_use"');
  const isAwaitedOutput =
    state.pending.size > 0 &&
    raw.includes('"type":"tool_result"') &&
    [...state.pending.keys()].some((id) => raw.includes(id));
  if (!isCall && !isAwaitedOutput) return;
  let line: TranscriptLine;
  try {
    line = JSON.parse(raw);
  } catch {
    return;
  }
  if (line.type !== "assistant" && line.type !== "user") return;
  const content = line.message?.content;
  if (!Array.isArray(content)) return;

  // The line's cwd is the Bash tool's working directory, which Claude Code keeps between calls
  // and resets when a `cd` leaves the allowed directories. A `cd` inside a command still counts.
  if (typeof line.cwd === "string") state.lastCwd = line.cwd;
  const base = state.lastCwd ?? cwd;
  const time = typeof line.timestamp === "string" ? Date.parse(line.timestamp) : Number.NaN;
  const at = Number.isFinite(time) ? time : state.lastAt;
  state.lastAt = at;

  for (const block of content as Block[]) {
    if (block?.type === "tool_use") scanToolUse(state, block, base, at);
    else if (block?.type === "tool_result") scanToolResult(state, block, at);
  }
}

/** Newest first, by the time of the transcript line; ties keep their order. */
function byTimeDesc<T>(entries: [T, number][]): T[] {
  return entries.sort((a, b) => b[1] - a[1]).map(([value]) => value);
}

function mergeWork(states: ScanState[]): SessionWork {
  const dirs = new Map<string, { at: number; branch: string | null }>();
  const prs = new Map<string, number>();
  const files = new Map<string, number>();
  for (const state of states) {
    for (const [dir, entry] of state.dirs) {
      if ((dirs.get(dir)?.at ?? -Infinity) <= entry.at) dirs.set(dir, entry);
    }
    for (const [url, at] of state.createdPrUrls) prs.set(url, Math.max(at, prs.get(url) ?? -Infinity));
    for (const [file, at] of state.files) files.set(file, Math.max(at, files.get(file) ?? -Infinity));
  }
  return {
    dirs: byTimeDesc([...dirs].map(([dir, e]) => [{ dir, branch: e.branch }, e.at])),
    createdPrUrls: byTimeDesc([...prs]),
    editedFiles: byTimeDesc([...files].map(([path, at]) => [{ path, at }, at])),
  };
}

/** Scan a whole transcript at once (the same rules as the incremental reader). */
export function scanTranscript(lines: string[], cwd: string): SessionWork {
  const state = newState();
  for (const raw of lines) scanLine(state, raw, cwd);
  return mergeWork([state]);
}

interface CacheEntry {
  offset: number;
  decoder: StringDecoder;
  rest: string;
  state: ScanState;
}

const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<SessionWork>>();

/**
 * Read what the session worked on, in its transcript and its subagents' transcripts. Only the
 * bytes added since the last call are read: the first call scans each file once, later polls
 * only the new lines.
 */
export function readSessionWork(jsonlPath: string, cwd: string): Promise<SessionWork> {
  // Overlapping polls share one read, so no part of a file is scanned twice.
  const running = inflight.get(jsonlPath);
  if (running) return running;
  const read = readAll(jsonlPath, cwd).finally(() => inflight.delete(jsonlPath));
  inflight.set(jsonlPath, read);
  return read;
}

/** Subagents of a session write to `<session id>/subagents/agent-*.jsonl` next to it. */
async function subagentFiles(jsonlPath: string): Promise<string[]> {
  const dir = join(jsonlPath.replace(/\.jsonl$/, ""), "subagents");
  const names = await readdir(dir).catch(() => [] as string[]);
  return names.filter((n) => n.endsWith(".jsonl")).map((n) => join(dir, n));
}

async function readAll(jsonlPath: string, cwd: string): Promise<SessionWork> {
  const files = [jsonlPath, ...(await subagentFiles(jsonlPath))];
  return mergeWork(await Promise.all(files.map((file) => scanNewBytes(file, cwd))));
}

async function scanNewBytes(path: string, cwd: string): Promise<ScanState> {
  const { size } = await stat(path);
  let entry = cache.get(path);
  if (!entry || size < entry.offset) {
    // New transcript, or one that was rewritten (shorter than what was read): start over.
    entry = { offset: 0, decoder: new StringDecoder("utf8"), rest: "", state: newState() };
    cache.set(path, entry);
  }
  if (size > entry.offset) {
    const file = await open(path, "r");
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
  return entry.state;
}

/** Forget transcripts (and their subagents') that no live session uses. */
export function pruneSessionWork(liveSessionPaths: Set<string>): void {
  const liveDirs = [...liveSessionPaths].map((p) => `${p.replace(/\.jsonl$/, "")}/`);
  for (const path of cache.keys()) {
    if (!liveSessionPaths.has(path) && !liveDirs.some((d) => path.startsWith(d))) cache.delete(path);
  }
}
