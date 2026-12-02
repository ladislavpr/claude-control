export type ViewMode = "grid" | "list";

export type SessionStatus = "working" | "idle" | "waiting" | "errored" | "finished";

export const statusLabels: Record<SessionStatus, string> = {
  working: "Working",
  idle: "Idle",
  waiting: "Waiting",
  errored: "Error",
  finished: "Finished",
};

export interface ClaudeSession {
  id: string;
  pid: number | null;
  workingDirectory: string;
  repoName: string | null;
  parentRepo: string | null;
  isWorktree: boolean;
  branch: string | null;
  status: SessionStatus;
  /** True when `status` comes from Claude Code's session registry, not from heuristics. */
  statusFromRegistry: boolean;
  lastActivity: string;
  startedAt: string | null;
  git: GitSummary | null;
  preview: ConversationPreview;
  taskSummary: TaskSummary | null;
  hasPendingToolUse: boolean;
  jsonlPath: string | null;
  /** The session's first pull request (prUrls[0]): the one keyboard shortcuts and actions open. */
  prUrl: string | null;
  /** Pull requests of the session's work, most relevant first (see resolveSessionWork). */
  prUrls: string[];
  /** Repos the session changed besides the one of its working directory. */
  otherRepos: RepoRef[];
  /**
   * Branches the session works on with commits no open PR contains: no PR yet, commits after a
   * merged or closed PR, or commits not pushed to an open PR.
   */
  unsubmittedBranches: RepoRef[];
  /** Repos the session works in (its own directory's first) that have uncommitted changes. */
  uncommitted: RepoChanges[];
  orphaned: boolean;
  tmuxSession: string | null;
}

/** Uncommitted changes in a repo a session works in. */
export interface RepoChanges extends RepoRef {
  /** Changed files the session edited itself, relative to the repo root. */
  ownFiles: string[];
  /** How many other files have uncommitted changes (not edited by this session). */
  otherFiles: number;
}

/** A repo a session works in. */
export interface RepoRef {
  /** The repo's (or worktree's) root directory. */
  path: string;
  name: string;
  branch: string | null;
}

export interface GitSummary {
  branch: string;
  changedFiles: number;
  additions: number;
  deletions: number;
  untrackedFiles: number;
  shortStat: string;
}

export interface ToolInfo {
  name: string;
  input: string | null;
  description: string | null;
  warnings: string[];
}

export interface ConversationPreview {
  lastUserMessage: string | null;
  lastAssistantText: string | null;
  /** Whether the assistant text came after the last user message */
  assistantIsNewer: boolean;
  lastTools: ToolInfo[];
  messageCount: number;
}

export interface TaskSummary {
  title: string;
  description: string | null;
  /** linear: Linear issue; claude: Claude Code's AI session title; prompt: first prompt; user: edited in the app. */
  source: "linear" | "claude" | "prompt" | "user";
  ticketId: string | null;
  ticketUrl: string | null;
}

export type PrChecks = "passing" | "failing" | "pending" | "none";
export type PrReviewDecision = "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED" | null;

export interface PrStatus {
  url: string;
  state: "OPEN" | "MERGED" | "CLOSED";
  checks: PrChecks;
  reviewDecision: PrReviewDecision;
  mergeable: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
  mergeStateStatus: "BEHIND" | "BLOCKED" | "CLEAN" | "DIRTY" | "DRAFT" | "HAS_HOOKS" | "UNKNOWN" | "UNSTABLE";
  checksDetail?: { total: number; passing: number; failing: number; pending: number };
  unresolvedThreads: number;
  commentCount: number;
  /** The commit the PR's head pointed to when this status was read. */
  headOid: string | null;
  /** Auto-merge is enabled: GitHub merges the PR on its own once it can. */
  autoMerge: boolean;
  /** The PR waits in the base branch's merge queue. */
  inMergeQueue: boolean;
  /** A draft: not ready for review, and GitHub will not merge it. */
  draft: boolean;
  /** Set when GitHub could not be read since this status went out of date: when it was read (epoch ms). */
  staleFrom?: number;
}

export interface SessionDetail extends ClaudeSession {
  conversation: ConversationMessage[];
  gitDiff: string | null;
}

export interface ConversationMessage {
  type: "user" | "assistant";
  timestamp: string;
  text: string | null;
  toolUses: { name: string; input?: Record<string, unknown> }[];
}

export interface SessionGroup {
  repoName: string;
  repoPath: string;
  sessions: ClaudeSession[];
}

/** Where a session stands, as judged by the summary model. */
export type SummaryPhase = "done" | "in_progress" | "waiting_for_user" | "blocked";

/** A short, model-written status of one session (the dashboard's "Summarize" button). */
export interface SessionSummary {
  phase: SummaryPhase;
  /** 1-2 sentences: what the session works on and where it stands. */
  text: string;
  /** The session's lastActivity the summary was made from; differs once the session moved on. */
  basedOn: string;
  generatedAt: string;
}

/** A summary as the API returns it: the summary, or why there is none. */
export type SummaryResult = SessionSummary | { error: string };

/** /api/sessions/close: what happened to the session's terminal. Left open: something else runs there, or the terminal cannot close tabs. */
export interface CloseResult {
  ok: true;
  terminal: "closed" | "left-open" | "none";
}
