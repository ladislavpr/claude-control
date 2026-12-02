import { readdir, stat } from "fs/promises";
import { basename, join } from "path";
import { claudeRunPids } from "./claude-cli";
import { ORPHAN_CHECK_INTERVAL_MS } from "./constants";
import { getGitDiff, getGitSummary, getMainWorktreePath } from "./git-info";
import { repoNameFromPath, workingDirToProjectDir } from "./paths";
import { getAllProcessInfos, ProcessInfo } from "./process-utils";
import { resolveUncommitted } from "./session-changes";
import { loadSessionMeta } from "./session-meta";
import { resolveSessionPrs } from "./session-prs";
import { pruneSessionWork, readSessionWork } from "./session-work";
import { type RegistryEntry, readSessionRegistry, sessionPids } from "./session-registry";
import {
  extractAiTitle,
  extractCustomTitle,
  extractBranch,
  extractPreview,
  extractSessionId,
  extractStartedAt,
  extractTaskSummary,
  getJsonlMtime,
  hasPendingToolUse,
  isAskingForInput,
  lastMessageHasError,
  linesToConversation,
  readFullConversation,
  readJsonlHead,
  readJsonlTail,
  withAiTitle,
} from "./session-reader";
import { classifyStatus } from "./status-classifier";
import {
  buildProcessTree,
  detectAllTmuxPanes,
  detectTmuxClients,
  evictStaleTerminalCache,
  findClaudePidsFromTree,
  getTtysForPids,
  isOrphaned,
} from "./terminal/detect";
import { ClaudeSession, ConversationPreview, SessionDetail } from "./types";

async function findLatestJsonl(projectDir: string, excludePaths?: Set<string>): Promise<string | null> {
  try {
    const entries = await readdir(projectDir);
    const jsonlFiles = entries.filter((e) => e.endsWith(".jsonl"));
    if (jsonlFiles.length === 0) return null;

    let latest: { path: string; mtime: number } | null = null;
    for (const f of jsonlFiles) {
      const fullPath = join(projectDir, f);
      if (excludePaths?.has(fullPath)) continue;
      try {
        const s = await stat(fullPath);
        if (!latest || s.mtimeMs > latest.mtime) {
          latest = { path: fullPath, mtime: s.mtimeMs };
        }
      } catch {
        // skip
      }
    }
    return latest?.path ?? null;
  } catch {
    return null;
  }
}

// Orphan check runs on a slower cadence than the main poll
let lastOrphanCheck = 0;
let orphanedPids = new Set<number>();
let pidTmuxSession = new Map<number, string>();

// Last AI title seen per session id. Only the transcript tail is read on each poll, and a long run
// of tool calls can push the latest `ai-title` line out of it; keep showing the last one meanwhile.
const lastAiTitles = new Map<string, string>();
// Last `/rename` title seen per session id, kept the same way.
const lastCustomTitles = new Map<string, string>();

async function buildSession(
  info: ProcessInfo,
  registryEntry: RegistryEntry | undefined,
  claimedPaths: Set<string>,
  orphaned: boolean,
  tmuxSession: string | null,
): Promise<ClaudeSession | null> {
  if (!info.workingDirectory) return null;

  const projectDir = workingDirToProjectDir(info.workingDirectory);
  const jsonlPath = registryEntry?.transcriptPath ?? (await findLatestJsonl(projectDir, claimedPaths));

  let sessionId = `pid-${info.pid}`;
  let startedAt: string | null = null;
  let branch: string | null = null;
  let preview: ConversationPreview = {
    lastUserMessage: null,
    lastAssistantText: null,
    assistantIsNewer: false,
    lastTools: [],
    messageCount: 0,
  };
  let hasError = false;
  let askingForInput = false;
  let pendingToolUse = false;
  let mtime: Date | null = null;
  let lastActivity = new Date().toISOString();
  let taskSummary: ClaudeSession["taskSummary"] = null;

  // PRs and repos come from what the session did (its transcript), not only from the branch that
  // happens to be checked out in the directory it was started in.
  const [jsonlResult, git, mainWorktreePath, work] = await Promise.all([
    jsonlPath
      ? Promise.all([readJsonlTail(jsonlPath), readJsonlHead(jsonlPath), getJsonlMtime(jsonlPath)])
      : Promise.resolve(null),
    getGitSummary(info.workingDirectory),
    getMainWorktreePath(info.workingDirectory),
    jsonlPath ? readSessionWork(jsonlPath, info.workingDirectory).catch(() => null) : null,
  ]);

  if (jsonlResult) {
    const [lines, headLines, jsonlMtime] = jsonlResult;
    mtime = jsonlMtime;
    sessionId = registryEntry?.sessionId ?? extractSessionId(lines) ?? sessionId;
    startedAt = extractStartedAt(lines);
    branch = extractBranch(lines);
    preview = extractPreview(lines);
    hasError = lastMessageHasError(lines);
    askingForInput = isAskingForInput(lines);
    pendingToolUse = hasPendingToolUse(lines);
    const aiTitle = extractAiTitle(lines) ?? lastAiTitles.get(sessionId) ?? null;
    if (aiTitle) lastAiTitles.set(sessionId, aiTitle);
    const customTitle = extractCustomTitle(lines) ?? lastCustomTitles.get(sessionId) ?? null;
    if (customTitle) lastCustomTitles.set(sessionId, customTitle);
    // A `/rename` title wins, as in Claude Code's own tab title.
    taskSummary = withAiTitle(extractTaskSummary(headLines), customTitle ?? aiTitle);
    if (mtime) lastActivity = mtime.toISOString();
  }

  const resolvedBranch = git?.branch ?? branch;
  const { prUrls, otherRepos, unsubmittedBranches, cwdRoot } = await resolveSessionPrs(
    work,
    info.workingDirectory,
    resolvedBranch ?? null,
  );
  const uncommitted = await resolveUncommitted(
    [...(cwdRoot ? [{ path: cwdRoot, name: basename(cwdRoot), branch: resolvedBranch ?? null }] : []), ...otherRepos],
    work?.editedFiles ?? [],
  );

  const isWorktree = mainWorktreePath !== null && mainWorktreePath !== info.workingDirectory;
  const parentRepo = isWorktree ? mainWorktreePath : null;

  // Claude Code's session registry reports working/idle/waiting itself, and "waiting" only while
  // a prompt actually blocks on the user. Without a registry entry (older Claude Code) or with a
  // status this app does not know, fall back to the heuristic classifier.
  const registryStatus = registryEntry?.status ?? null;
  const status: ClaudeSession["status"] =
    registryStatus ??
    classifyStatus({
      pid: info.pid,
      jsonlMtime: mtime,
      cpuPercent: info.cpuPercent,
      hasError,
      isAskingForInput: askingForInput,
      hasPendingToolUse: pendingToolUse,
    });

  // Recent user activity overrides orphan detection — if the session had
  // input within the last 60s it's clearly not abandoned.
  const recentActivity = mtime !== null && Date.now() - mtime.getTime() < 60_000;

  return {
    id: sessionId,
    pid: info.pid,
    workingDirectory: info.workingDirectory,
    repoName: repoNameFromPath(info.workingDirectory),
    parentRepo,
    isWorktree,
    branch: resolvedBranch,
    status,
    statusFromRegistry: registryStatus !== null,
    lastActivity,
    startedAt,
    git,
    preview,
    hasPendingToolUse: pendingToolUse,
    taskSummary,
    jsonlPath,
    prUrl: prUrls[0] ?? null,
    prUrls,
    otherRepos,
    unsubmittedBranches,
    uncommitted,
    orphaned: recentActivity ? false : orphaned,
    tmuxSession,
  };
}

export async function discoverSessions(): Promise<ClaudeSession[]> {
  // Single ps call builds the full tree (pid, ppid, %cpu, comm) —
  // extract claude PIDs and their CPU% from it, then one lsof for cwds
  const [processTree, registry, meta] = await Promise.all([
    buildProcessTree(),
    readSessionRegistry(),
    loadSessionMeta(),
  ]);
  // buildProcessTree returns an empty tree when `ps` fails (a machine always has processes).
  // Fail the request instead of answering "no sessions": the dashboard then keeps its last list.
  if (processTree.size === 0) throw new Error("Could not list processes (ps failed)");

  // Not every process named `claude` is a session (e.g. the Claude in Chrome bridge, or the
  // `claude -p` runs this app starts for summaries)
  const pids = sessionPids(findClaudePidsFromTree(processTree), registry).filter((pid) => !claudeRunPids.has(pid));
  // When lsof has no cwd for a session (it timed out or the process just changed), fall back to
  // the cwd Claude Code recorded in its registry instead of dropping the session.
  const processInfos = (await getAllProcessInfos(pids, processTree)).map((info) =>
    info.workingDirectory ? info : { ...info, workingDirectory: registry?.entries.get(info.pid)?.cwd ?? null },
  );

  // Clean up terminal cache entries for dead PIDs
  const activePids = new Set(pids);
  evictStaleTerminalCache(activePids);

  // Orphan check on slower interval — batched to minimize subprocess calls
  const now = Date.now();
  if (now - lastOrphanCheck >= ORPHAN_CHECK_INTERVAL_MS) {
    lastOrphanCheck = now;
    const [ttyMap, tmuxPanes, tmuxClients] = await Promise.all([
      getTtysForPids(pids),
      detectAllTmuxPanes(),
      detectTmuxClients(),
    ]);
    // Build set of tmux session names that have at least one attached client
    const attachedTmuxSessions = new Set(tmuxClients.map((c) => c.sessionName));
    const newOrphaned = new Set<number>();
    const newPidTmuxSession = new Map<number, string>();
    for (const pid of pids) {
      const tty = ttyMap.get(pid);
      const paneInfo = tty ? tmuxPanes.get(tty) : undefined;
      const inTmux = paneInfo !== undefined;
      const tmuxSessionHasClient = paneInfo ? attachedTmuxSessions.has(paneInfo.sessionName) : false;
      if (isOrphaned(pid, processTree, inTmux, tmuxSessionHasClient)) {
        newOrphaned.add(pid);
      }
      if (paneInfo) {
        newPidTmuxSession.set(pid, paneInfo.sessionName);
      }
    }
    orphanedPids = newOrphaned;
    pidTmuxSession = newPidTmuxSession;
  }

  // Collect transcript paths claimed by registry entries so fallback doesn't reuse them
  const claimedPaths = new Set<string>();
  for (const [pid, entry] of registry?.entries ?? []) {
    if (entry.transcriptPath && activePids.has(pid)) {
      claimedPaths.add(entry.transcriptPath);
    }
  }

  const results = await Promise.all(
    processInfos
      .filter((info) => info.workingDirectory !== null)
      .map((info) =>
        buildSession(
          info,
          registry?.entries.get(info.pid),
          claimedPaths,
          orphanedPids.has(info.pid),
          pidTmuxSession.get(info.pid) ?? null,
        ),
      ),
  );

  const sessions = results.filter((s): s is ClaudeSession => s !== null);

  // Forget titles of sessions that are gone
  const liveIds = new Set(sessions.map((s) => s.id));
  for (const id of lastAiTitles.keys()) {
    if (!liveIds.has(id)) lastAiTitles.delete(id);
  }
  for (const id of lastCustomTitles.keys()) {
    if (!liveIds.has(id)) lastCustomTitles.delete(id);
  }
  pruneSessionWork(new Set(sessions.flatMap((s) => (s.jsonlPath ? [s.jsonlPath] : []))));

  // Merge user-provided title/description overrides
  for (const session of sessions) {
    const overrides = meta[session.id];
    if (!overrides) continue;
    if (!session.taskSummary) {
      session.taskSummary = { title: "", description: null, source: "user", ticketId: null, ticketUrl: null };
    }
    if (overrides.title !== undefined) {
      session.taskSummary.title = overrides.title;
      session.taskSummary.source = "user";
    }
    if (overrides.description !== undefined) {
      session.taskSummary.description = overrides.description;
    }
  }

  return sessions;
}

export async function getSessionDetail(sessionId: string): Promise<SessionDetail | null> {
  const sessions = await discoverSessions();
  const session = sessions.find((s) => s.id === sessionId);
  if (!session) return null;

  let conversation: SessionDetail["conversation"] = [];
  let gitDiff: string | null = null;

  if (session.jsonlPath) {
    const allLines = await readFullConversation(session.jsonlPath);
    conversation = linesToConversation(allLines);
  }

  gitDiff = await getGitDiff(session.workingDirectory);

  return {
    ...session,
    conversation,
    gitDiff,
  };
}
