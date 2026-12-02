import { NextResponse } from "next/server";
import { parsePrUrl, readPrStatuses } from "@/lib/github-prs";
import { createPrStatusCache } from "@/lib/pr-status-cache";

/** More PRs than all sessions can list (12 each): a sanity bound on one request. */
const MAX_URLS = 300;

const cache = createPrStatusCache(readPrStatuses);

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const prUrls: unknown = body?.prUrls;

    if (!Array.isArray(prUrls)) {
      return NextResponse.json({ error: "Missing prUrls array" }, { status: 400 });
    }
    // Only GitHub PR URLs, each once: anything else gets no status.
    const urls = [
      ...new Set(prUrls.filter((url): url is string => typeof url === "string" && parsePrUrl(url) !== null)),
    ].slice(0, MAX_URLS);

    return NextResponse.json({ statuses: await cache.get(urls) });
  } catch (error) {
    console.error("PR status fetch failed:", error);
    return NextResponse.json({ error: "Failed to fetch PR statuses" }, { status: 500 });
  }
}
