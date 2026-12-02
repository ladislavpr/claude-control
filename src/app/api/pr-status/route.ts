import { execFile } from "child_process";
import { NextResponse } from "next/server";
import { promisify } from "util";
import { createLimiter } from "@/lib/claude-cli";
import { type CachedPrStatus, isFresh, KEEP_MS } from "@/lib/pr-status-cache";
import { PrChecks, PrStatus } from "@/lib/types";

const execFileAsync = promisify(execFile);

/** PR URL → its latest status read from GitHub. */
const cache = new Map<string, CachedPrStatus>();
/** PRs whose status is read at once (two `gh` calls each): one session can list a dozen. */
const withSlot = createLimiter(6);

function parsePrNumber(prUrl: string): { owner: string; repo: string; number: number } | null {
  const match = prUrl.match(/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/);
  if (!match) return null;
  return { owner: match[1], repo: match[2], number: parseInt(match[3]) };
}

/**
 * What `gh pr view` does not report: review threads, comments and the merge queue. Throws when
 * GitHub cannot tell: zero unresolved threads must not make a PR look ready to merge.
 */
async function fetchReviewThreads(
  prUrl: string,
  cwd: string,
): Promise<{ unresolvedThreads: number; commentCount: number; inMergeQueue: boolean }> {
  const parsed = parsePrNumber(prUrl);
  if (!parsed) return { unresolvedThreads: 0, commentCount: 0, inMergeQueue: false };

  const query = `query {
    repository(owner: "${parsed.owner}", name: "${parsed.repo}") {
      pullRequest(number: ${parsed.number}) {
        reviewThreads(first: 100) {
          nodes { isResolved }
        }
        comments { totalCount }
        isInMergeQueue
      }
    }
  }`;

  const { stdout } = await execFileAsync("gh", ["api", "graphql", "-f", `query=${query}`], {
    cwd,
    timeout: 10000,
  });

  const data = JSON.parse(stdout.trim());
  const pr = data?.data?.repository?.pullRequest;
  if (!pr) throw new Error(`No pull request data for ${prUrl}`);

  const threads = pr.reviewThreads?.nodes ?? [];
  const unresolvedThreads = threads.filter((t: { isResolved: boolean }) => !t.isResolved).length;
  const commentCount = pr.comments?.totalCount ?? 0;

  return { unresolvedThreads, commentCount, inMergeQueue: !!pr.isInMergeQueue };
}

async function fetchPrStatus(prUrl: string, cwd: string): Promise<PrStatus | null> {
  try {
    // Fetch checks + merge state and review threads in parallel
    const [ghResult, threadResult] = await Promise.all([
      execFileAsync(
        "gh",
        [
          "pr",
          "view",
          prUrl,
          "--json",
          "url,state,statusCheckRollup,reviewDecision,mergeable,mergeStateStatus,headRefOid,autoMergeRequest",
        ],
        { cwd, timeout: 10000 },
      ),
      fetchReviewThreads(prUrl, cwd),
    ]);

    const data = JSON.parse(ghResult.stdout.trim());

    // Parse check rollup
    const rollup: Array<{ status?: string; conclusion?: string; state?: string }> = data.statusCheckRollup ?? [];
    let passing = 0;
    let failing = 0;
    let pending = 0;

    for (const check of rollup) {
      // SKIPPED and NEUTRAL are terminal states — treat as done so the
      // pending spinner doesn't hang when path filters skip half the matrix.
      if (
        check.conclusion === "SUCCESS" ||
        check.conclusion === "SKIPPED" ||
        check.conclusion === "NEUTRAL" ||
        check.state === "SUCCESS"
      ) {
        passing++;
      } else if (
        check.conclusion === "FAILURE" ||
        check.conclusion === "TIMED_OUT" ||
        check.conclusion === "CANCELLED" ||
        check.conclusion === "ACTION_REQUIRED" ||
        check.conclusion === "STARTUP_FAILURE" ||
        check.state === "FAILURE" ||
        check.state === "ERROR"
      ) {
        failing++;
      } else {
        pending++;
      }
    }

    const total = rollup.length;
    let checks: PrChecks = "none";
    if (total > 0) {
      if (failing > 0) checks = "failing";
      else if (pending > 0) checks = "pending";
      else checks = "passing";
    }

    return {
      url: data.url ?? prUrl,
      state: data.state ?? "OPEN",
      checks,
      reviewDecision: data.reviewDecision || null,
      mergeable: data.mergeable ?? "UNKNOWN",
      mergeStateStatus: data.mergeStateStatus ?? "UNKNOWN",
      checksDetail: total > 0 ? { total, passing, failing, pending } : undefined,
      unresolvedThreads: threadResult.unresolvedThreads,
      commentCount: threadResult.commentCount,
      headOid: data.headRefOid || null,
      autoMerge: !!data.autoMergeRequest,
      inMergeQueue: threadResult.inMergeQueue,
    };
  } catch {
    return null;
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const { prUrls, cwds, activity } = body as { prUrls: string[]; cwds: string[]; activity?: unknown[] };

    if (!prUrls || !Array.isArray(prUrls)) {
      return NextResponse.json({ error: "Missing prUrls array" }, { status: 400 });
    }

    const now = Date.now();
    for (const [key, entry] of cache) {
      if (now - entry.ts > KEEP_MS) cache.delete(key);
    }
    const results: Record<string, PrStatus | null> = {};

    const fetches = prUrls.map(async (url, i) => {
      const sessionActivity = typeof activity?.[i] === "number" ? activity[i] : 0;
      const cached = cache.get(url);
      if (cached && isFresh(cached, now, sessionActivity)) {
        results[url] = cached.data;
        return;
      }

      const cwd = cwds?.[i] || process.cwd();
      const status = await withSlot(() => fetchPrStatus(url, cwd));
      if (status) {
        cache.set(url, { data: status, ts: now, activity: sessionActivity });
      }
      // GitHub could not be read this time: the last status stands in rather than no badge.
      results[url] = status ?? cached?.data ?? null;
    });

    await Promise.all(fetches);

    return NextResponse.json({ statuses: results });
  } catch (error) {
    console.error("PR status fetch failed:", error);
    return NextResponse.json({ error: "Failed to fetch PR statuses" }, { status: 500 });
  }
}
