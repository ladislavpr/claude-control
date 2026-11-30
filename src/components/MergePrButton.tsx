"use client";

import { useEffect, useState } from "react";
import { usePromptSender } from "@/hooks/usePromptSender";
import { mergePrPrompt } from "@/lib/next-actions";
import type { PrStatus } from "@/lib/types";

/** How long the pill waits for the confirming click. */
const CONFIRM_FOR_MS = 4000;
/** A confirming click this soon after arming is the second half of a double click, not a decision. */
const MIN_CONFIRM_DELAY_MS = 500;

/**
 * Asks the session to merge a pull request that looks ready (an experimental next action). A
 * merge cannot be undone: the first click only arms the pill, a separate second click sends.
 */
export function MergePrButton({
  status,
  label,
  pid,
  canSend,
}: {
  status: PrStatus;
  /** "repo#123" (see prLabel). */
  label: string;
  pid?: number | null;
  canSend: boolean;
}) {
  const { state, send } = usePromptSender(pid, canSend);
  const [armedAt, setArmedAt] = useState<number | null>(null);
  // Armed only while the session can take the prompt: a busy spell in between disarms it, so a
  // single click later never merges after a gap the user did not see.
  const [couldSend, setCouldSend] = useState(canSend);
  if (couldSend !== canSend) {
    setCouldSend(canSend);
    if (!canSend) setArmedAt(null);
  }
  const armed = armedAt !== null && canSend;

  useEffect(() => {
    if (armedAt === null) return;
    const timer = setTimeout(() => setArmedAt(null), CONFIRM_FOR_MS);
    return () => clearTimeout(timer);
  }, [armedAt]);

  const click = (e: React.MouseEvent<HTMLButtonElement>) => {
    // The pill sits on the card: the click must not also (de)select it.
    e.stopPropagation();
    e.currentTarget.blur();
    if (!canSend) return;
    // React re-renders between two clicks, so armedAt is current even within a double click.
    if (armedAt === null) {
      setArmedAt(Date.now());
      return;
    }
    if (e.detail > 1 || Date.now() - armedAt < MIN_CONFIRM_DELAY_MS) return;
    setArmedAt(null);
    send(mergePrPrompt(status));
  };

  const tip = !canSend
    ? `Merge ${label} · available when the session is idle`
    : state === "sent"
      ? "Merge prompt sent"
      : state === "failed"
        ? "Merge prompt failed: see the console"
        : armed
          ? `Click again to ask the session to merge ${label}`
          : `${label} looks ready: no merge blockers, checks and reviews clear · click twice to ask the session to merge it`;

  return (
    <button
      type="button"
      onClick={click}
      data-tip={tip}
      className={`has-tooltip inline-flex items-center gap-1 px-1.5 py-0.5 rounded-sm border text-[11px] transition ${
        !canSend
          ? "bg-white/2 border-white/5 text-zinc-600 cursor-default"
          : armed
            ? "bg-emerald-500/25 border-emerald-400/60 text-emerald-200 cursor-pointer"
            : "bg-emerald-500/10 border-emerald-500/25 text-emerald-300 cursor-pointer hover:bg-emerald-500/20"
      }`}
    >
      <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" />
      </svg>
      {state === "sent" ? "Sent" : state === "failed" ? "Failed" : armed ? "Confirm merge" : "Merge"}
    </button>
  );
}
