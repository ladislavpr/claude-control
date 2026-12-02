import { execFile } from "child_process";
import { promisify } from "util";
import type { PrChecks, PrStatus } from "./types";

const execFileAsync = promisify(execFile);

/** A GitHub pull request URL, nothing before or after it. */
const PR_URL = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)$/;
/**
 * PRs read in one GraphQL query. GitHub charges a query by the connections it pages (about 3 per
 * PR here, 100 to a point), so a batch this size costs about one point of the 5000 per hour.
 */
export const BATCH_SIZE = 25;
const READ_TIMEOUT_MS = 20_000;

export function parsePrUrl(url: string): { owner: string; repo: string; number: number } | null {
  const m = url.match(PR_URL);
  return m ? { owner: m[1], repo: m[2], number: Number(m[3]) } : null;
}

const PR_FIELDS = `fragment Pr on PullRequest {
  state isDraft mergeable mergeStateStatus reviewDecision headRefOid isInMergeQueue
  autoMergeRequest { enabledAt }
  comments { totalCount }
  reviewThreads(first: 100) { totalCount nodes { isResolved } }
  commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) {
    totalCount
    nodes { ... on CheckRun { status conclusion } ... on StatusContext { state } }
  } } } } }
}`;

/**
 * The `gh api graphql` arguments that read the given PRs (one alias each, p0, p1, …) and the rate
 * limit left. Owners, repos and numbers go in as variables, never into the query text.
 */
export function prQueryArgs(prs: { owner: string; repo: string; number: number }[]): string[] {
  const vars = prs.map((_, i) => `$o${i}: String!, $r${i}: String!, $n${i}: Int!`).join(", ");
  const aliases = prs
    .map((_, i) => `p${i}: repository(owner: $o${i}, name: $r${i}) { pullRequest(number: $n${i}) { ...Pr } }`)
    .join("\n");
  const query = `query(${vars}) {\nrateLimit { remaining resetAt }\n${aliases}\n}\n${PR_FIELDS}`;
  return [
    "api",
    "graphql",
    "-f",
    `query=${query}`,
    // -f passes a string as is; -F types the number.
    ...prs.flatMap((pr, i) => ["-f", `o${i}=${pr.owner}`, "-f", `r${i}=${pr.repo}`, "-F", `n${i}=${pr.number}`]),
  ];
}

interface GqlCheck {
  status?: string;
  conclusion?: string | null;
  state?: string;
}
export interface GqlPr {
  state: PrStatus["state"];
  mergeable: PrStatus["mergeable"];
  mergeStateStatus: PrStatus["mergeStateStatus"];
  reviewDecision: PrStatus["reviewDecision"];
  headRefOid: string | null;
  isInMergeQueue: boolean;
  isDraft: boolean;
  autoMergeRequest: unknown;
  comments: { totalCount: number };
  reviewThreads: { totalCount: number; nodes: { isResolved: boolean }[] };
  commits: {
    nodes: { commit: { statusCheckRollup: { contexts: { totalCount: number; nodes: GqlCheck[] } } | null } }[];
  };
}

/** SKIPPED and NEUTRAL are done: a path filter skipping half the matrix must not leave the checks pending. */
const PASSED = new Set(["SUCCESS", "SKIPPED", "NEUTRAL"]);
const FAILED = new Set(["FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE", "ERROR"]);

/**
 * A PR's status from its GraphQL fields. Threads or checks past the first 100 were not read: they
 * count as unresolved and pending, so a PR with that many never looks ready to merge.
 */
export function toPrStatus(url: string, pr: GqlPr): PrStatus {
  const contexts = pr.commits.nodes[0]?.commit.statusCheckRollup?.contexts;
  const read = contexts?.nodes ?? [];
  const total = contexts?.totalCount ?? 0;
  const passing = read.filter((c) => PASSED.has(c.conclusion ?? c.state ?? "")).length;
  const failing = read.filter((c) => FAILED.has(c.conclusion ?? c.state ?? "")).length;
  const pending = total - passing - failing;
  const checks: PrChecks = total === 0 ? "none" : failing > 0 ? "failing" : pending > 0 ? "pending" : "passing";

  const threads = pr.reviewThreads;
  const unread = threads.totalCount - threads.nodes.length;
  return {
    url,
    state: pr.state,
    checks,
    reviewDecision: pr.reviewDecision ?? null,
    mergeable: pr.mergeable ?? "UNKNOWN",
    mergeStateStatus: pr.mergeStateStatus ?? "UNKNOWN",
    checksDetail: total > 0 ? { total, passing, failing, pending } : undefined,
    unresolvedThreads: threads.nodes.filter((t) => !t.isResolved).length + unread,
    commentCount: pr.comments.totalCount,
    headOid: pr.headRefOid || null,
    autoMerge: !!pr.autoMergeRequest,
    inMergeQueue: !!pr.isInMergeQueue,
    draft: !!pr.isDraft,
  };
}

export interface PrRead {
  /** URL → its status, or null when GitHub did not return it. */
  statuses: Map<string, PrStatus | null>;
  /** The GraphQL points left this hour, and when they refill (epoch ms); null when unknown. */
  rateLimit: { remaining: number; resetAt: number } | null;
}

/** Reads one batch. A PR GitHub cannot return (deleted, no access) is null; the others still count. */
async function readBatch(urls: string[]): Promise<PrRead> {
  const prs = urls.map((url) => parsePrUrl(url)!);
  let stdout: string;
  try {
    ({ stdout } = await execFileAsync("gh", prQueryArgs(prs), { timeout: READ_TIMEOUT_MS }));
  } catch (err) {
    // With an error for one PR, gh exits non-zero but still prints the data of the others.
    stdout = (err as { stdout?: string }).stdout ?? "";
  }
  let data: Record<string, { pullRequest?: GqlPr | null } | null> & {
    rateLimit?: { remaining: number; resetAt: string };
  } = {};
  try {
    data = JSON.parse(stdout).data ?? {};
  } catch {
    // Nothing readable: every PR of the batch failed.
  }
  const statuses = new Map<string, PrStatus | null>();
  urls.forEach((url, i) => {
    const pr = data[`p${i}`]?.pullRequest;
    statuses.set(url, pr ? toPrStatus(url, pr) : null);
  });
  const limit = data.rateLimit;
  return {
    statuses,
    rateLimit: limit ? { remaining: limit.remaining, resetAt: Date.parse(limit.resetAt) } : null,
  };
}

/** Reads the status of GitHub PRs (URLs as parsePrUrl accepts), BATCH_SIZE per `gh` call. */
export async function readPrStatuses(urls: string[]): Promise<PrRead> {
  const batches: string[][] = [];
  for (let i = 0; i < urls.length; i += BATCH_SIZE) batches.push(urls.slice(i, i + BATCH_SIZE));
  const reads = await Promise.all(batches.map(readBatch));
  const statuses = new Map(reads.flatMap((r) => [...r.statuses]));
  const limits = reads.flatMap((r) => (r.rateLimit ? [r.rateLimit] : []));
  const rateLimit = limits.length > 0 ? limits.reduce((a, b) => (a.remaining <= b.remaining ? a : b)) : null;
  return { statuses, rateLimit };
}
