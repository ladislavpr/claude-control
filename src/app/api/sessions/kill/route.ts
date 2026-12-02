import { NextResponse } from "next/server";
import { killClaudeProcess } from "@/lib/process-utils";

export async function POST(request: Request) {
  try {
    const { pid } = (await request.json()) as { pid: number };

    if (!pid || typeof pid !== "number") {
      return NextResponse.json({ error: "Missing or invalid pid" }, { status: 400 });
    }

    if (!(await killClaudeProcess(pid))) {
      return NextResponse.json({ error: "PID is not a claude process" }, { status: 403 });
    }

    return NextResponse.json({ ok: true });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
