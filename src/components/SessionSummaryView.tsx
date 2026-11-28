import { SessionSummary, SummaryPhase } from "@/lib/types";

/** A summary as the API returns it: the summary, or why there is none. */
export type SummaryResult = SessionSummary | { error: string };

const phaseStyles: Record<SummaryPhase, { label: string; className: string }> = {
  done: { label: "Done", className: "text-emerald-300 bg-emerald-500/10 border-emerald-500/20" },
  in_progress: { label: "In progress", className: "text-sky-300 bg-sky-500/10 border-sky-500/20" },
  waiting_for_user: { label: "Needs you", className: "text-amber-300 bg-amber-500/10 border-amber-500/20" },
  blocked: { label: "Blocked", className: "text-red-300 bg-red-500/10 border-red-500/20" },
};

function minutesAgo(iso: string): string {
  const minutes = Math.floor((Date.now() - new Date(iso).getTime()) / 60_000);
  return minutes < 1 ? "just now" : `${minutes}m ago`;
}

/** The model-written status of a session, shown on its card after "Summarize". */
export function SessionSummaryView({ summary, loading }: { summary?: SummaryResult; loading?: boolean }) {
  if (loading && !summary) {
    return (
      <div className="mb-3 flex items-center gap-2 text-xs text-zinc-500">
        <span className="w-3 h-3 rounded-full border-2 border-zinc-700 border-t-zinc-400 animate-spin" />
        Summarizing…
      </div>
    );
  }
  if (!summary) return null;
  if ("error" in summary) {
    return <p className="mb-3 text-xs text-zinc-500">No summary: {summary.error}</p>;
  }
  const phase = phaseStyles[summary.phase];
  return (
    <div className="mb-3 rounded-lg border border-white/6 bg-white/2 px-3 py-2">
      <div className="mb-1 flex items-center gap-2">
        <span className={`rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${phase.className}`}>
          {phase.label}
        </span>
        <span className="text-[10px] text-zinc-600">
          {loading ? "updating…" : `summary ${minutesAgo(summary.generatedAt)}`}
        </span>
      </div>
      <p className="text-xs leading-relaxed text-zinc-300">{summary.text}</p>
    </div>
  );
}
