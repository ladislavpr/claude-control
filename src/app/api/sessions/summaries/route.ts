import { NextResponse } from "next/server";
import { discoverSessions } from "@/lib/discovery";
import { pruneSummaryCache, summarizeSession } from "@/lib/session-summary";
import { SessionSummary } from "@/lib/types";

export const dynamic = "force-dynamic";

type SummaryResult = SessionSummary | { error: string };

/**
 * Summarize sessions with a model call each (cached until a transcript changes).
 * Body: `{ ids?: string[] }`, the session ids to summarize; all sessions when omitted.
 */
export async function POST(request: Request) {
  let ids: unknown;
  try {
    ({ ids } = (await request.json()) as { ids?: unknown });
  } catch {
    ids = undefined;
  }
  if (ids !== undefined && (!Array.isArray(ids) || !ids.every((id) => typeof id === "string"))) {
    return NextResponse.json({ error: "ids must be an array of session ids" }, { status: 400 });
  }

  const sessions = await discoverSessions();
  pruneSummaryCache(new Set(sessions.map((s) => s.id)));
  const wanted = ids ? sessions.filter((s) => (ids as string[]).includes(s.id)) : sessions;

  const entries = await Promise.all(
    wanted.map(async (session): Promise<[string, SummaryResult]> => {
      try {
        return [session.id, await summarizeSession(session)];
      } catch (error) {
        return [session.id, { error: error instanceof Error ? error.message : "Summary failed" }];
      }
    }),
  );
  return NextResponse.json({ summaries: Object.fromEntries(entries) });
}
