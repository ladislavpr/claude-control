import { NextResponse } from "next/server";
import { discoverSessions } from "@/lib/discovery";
import { pruneSummaryCache, summarizeSession } from "@/lib/session-summary";
import { SummaryResult } from "@/lib/types";

export const dynamic = "force-dynamic";

const MAX_IDS = 200;

/**
 * Summarize sessions with a model call each (cached until a transcript changes).
 * Body: `{ ids: string[] }`, the ids of the sessions to summarize. Only discovered sessions are
 * summarized: the transcript paths come from discovery, never from the request.
 */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { ids?: unknown } | null;
  const ids = body?.ids;
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_IDS || !ids.every((id) => typeof id === "string")) {
    return NextResponse.json({ error: `ids must be 1-${MAX_IDS} session ids` }, { status: 400 });
  }

  let sessions;
  try {
    sessions = await discoverSessions();
  } catch (error) {
    console.error("Failed to discover sessions:", error);
    return NextResponse.json({ error: "Discovery failed" }, { status: 500 });
  }
  pruneSummaryCache(new Set(sessions.map((s) => s.id)));

  const wanted = new Set(ids);
  const entries = await Promise.all(
    sessions
      .filter((s) => wanted.has(s.id))
      .map(async (session): Promise<[string, SummaryResult]> => {
        try {
          return [session.id, await summarizeSession(session)];
        } catch (error) {
          return [session.id, { error: error instanceof Error ? error.message : "Summary failed" }];
        }
      }),
  );
  return NextResponse.json({ summaries: Object.fromEntries(entries) });
}
