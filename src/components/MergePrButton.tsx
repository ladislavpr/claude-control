"use client";

import { useEffect, useState } from "react";
import { usePromptSender } from "@/hooks/usePromptSender";
import { mergePrPrompt } from "@/lib/next-actions";

/** How long the pill waits for the confirming click. */
const CONFIRM_FOR_MS = 4000;

/**
 * Asks the session to merge a pull request GitHub reports ready (an experimental next action).
 * A merge cannot be undone: the first click only arms the pill, a second click sends the prompt.
 */
export function MergePrButton({
  url,
  label,
  pid,
  canSend,
}: {
  url: string;
  /** "repo#123" (see prLabel). */
  label: string;
  pid?: number | null;
  canSend: boolean;
}) {
  const { state, send } = usePromptSender(pid, canSend);
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    if (!confirming) return;
    const timer = setTimeout(() => setConfirming(false), CONFIRM_FOR_MS);
    return () => clearTimeout(timer);
  }, [confirming]);

  const click = (e: React.MouseEvent<HTMLButtonElement>) => {
    // The pill sits on the card: the click must not also (de)select it.
    e.stopPropagation();
    e.currentTarget.blur();
    if (!canSend) return;
    if (!confirming) {
      setConfirming(true);
      return;
    }
    setConfirming(false);
    send(mergePrPrompt(url));
  };

  const tip = !canSend
    ? `Merge ${label} · available when the session is idle`
    : state === "sent"
      ? "Merge prompt sent"
      : confirming
        ? `Click again to ask the session to merge ${label}`
        : `${label} is ready to merge (checks pass, reviews done) · click twice to ask the session to merge it`;

  return (
    <button
      type="button"
      onClick={click}
      data-tip={tip}
      className={`has-tooltip inline-flex items-center gap-1 px-1.5 py-0.5 rounded-sm border text-[11px] transition ${
        !canSend
          ? "bg-white/2 border-white/5 text-zinc-600 cursor-default"
          : confirming
            ? "bg-emerald-500/25 border-emerald-400/60 text-emerald-200 cursor-pointer"
            : "bg-emerald-500/10 border-emerald-500/25 text-emerald-300 cursor-pointer hover:bg-emerald-500/20"
      }`}
    >
      <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" />
      </svg>
      {state === "sent" ? "Sent" : confirming ? "Confirm merge" : "Merge"}
    </button>
  );
}
