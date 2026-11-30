"use client";

import { useState } from "react";
import { sendMessageAction } from "@/lib/actions";
import { fixPrPrompt, type PrFixItem, prFixItems } from "@/lib/next-actions";
import type { PrStatus } from "@/lib/types";
import { prLabel } from "./PrStatusBadge";

const stop = (e: React.MouseEvent) => e.stopPropagation();

/**
 * Asks the session to fix what its open pull requests need (an experimental next action): a
 * click sends everything checked (all of it unless unchecked in the checklist the arrow opens).
 */
export function FixPrButton({
  prs,
  pid,
  canSend,
}: {
  prs: { url: string; status: PrStatus }[];
  pid?: number | null;
  canSend: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [skipped, setSkipped] = useState<Set<string>>(new Set());
  // "sending" until the request settles, then "sent" for a moment: no prompt is typed twice.
  const [state, setState] = useState<"ready" | "sending" | "sent">("ready");
  const items = prFixItems(prs.map((pr) => ({ ...pr, label: prLabel(pr.url) })));
  if (items.length === 0) return null;

  const chosen = items.filter((i) => !skipped.has(i.id));
  const describe = (list: PrFixItem[]) => list.map((i) => `${i.label} – ${i.task}`).join("; ");
  const send = (e: React.MouseEvent<HTMLButtonElement>) => {
    stop(e);
    e.currentTarget.blur();
    if (!canSend || !pid || chosen.length === 0 || state !== "ready") return;
    setState("sending");
    sendMessageAction(pid, fixPrPrompt(chosen)).then(
      () => {
        // The next problems start fully checked again.
        setOpen(false);
        setSkipped(new Set());
        setState("sent");
        setTimeout(() => setState("ready"), 2000);
      },
      (err) => {
        setState("ready");
        console.error("Fix PR prompt failed:", err);
      },
    );
  };
  const toggle = (id: string) =>
    setSkipped((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const tone = !canSend
    ? "bg-white/2 border-white/5 text-zinc-600"
    : items.some((i) => i.blocking)
      ? "bg-red-500/10 border-red-500/25 text-red-300"
      : "bg-amber-500/10 border-amber-500/25 text-amber-300";
  const hover = canSend ? "cursor-pointer hover:bg-white/6" : "cursor-default";
  const tip =
    state === "sent"
      ? "Fix prompt sent"
      : chosen.length === 0
        ? "Nothing checked: open the list to choose what to fix"
        : `Ask the session: ${describe(chosen)}${canSend ? "" : " · available when the session is idle"}`;

  return (
    <>
      <span className={`inline-flex items-stretch rounded-sm border text-[11px] ${tone}`}>
        <button
          type="button"
          onClick={send}
          data-tip={tip}
          className={`has-tooltip inline-flex items-center gap-1 px-1.5 py-0.5 rounded-l-sm transition ${hover}`}
        >
          <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M11.42 15.17L17.25 21A2.652 2.652 0 0021 17.25l-5.877-5.877M11.42 15.17l2.496-3.03c.317-.384.74-.626 1.208-.766M11.42 15.17l-4.655 5.653a2.548 2.548 0 11-3.586-3.586l6.837-5.63m5.108-.233c.55-.164 1.163-.188 1.743-.14a4.5 4.5 0 004.486-6.336l-3.276 3.277a3.004 3.004 0 01-2.25-2.25l3.276-3.276a4.5 4.5 0 00-6.336 4.486c.091 1.076-.071 2.264-.904 2.95l-.102.085"
            />
          </svg>
          Fix PR
        </button>
        <button
          type="button"
          onClick={(e) => {
            stop(e);
            setOpen((o) => !o);
          }}
          data-tip="Choose what to fix"
          className="has-tooltip px-1 border-l border-current/20 rounded-r-sm cursor-pointer hover:bg-white/6 transition"
        >
          {open ? "▴" : "▾"}
        </button>
      </span>
      {open && (
        // The click handler only keeps clicks in the checklist off the card.
        <div
          onClick={stop}
          className="basis-full flex flex-col gap-1 rounded-sm border border-white/8 bg-white/3 p-2 text-[11px] text-zinc-300"
        >
          {items.map((item) => (
            <label key={item.id} className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={!skipped.has(item.id)}
                onChange={() => toggle(item.id)}
                className="accent-amber-400"
              />
              <span className="font-mono text-zinc-400">{item.label}</span>
              <span>{item.task}</span>
            </label>
          ))}
          <button
            type="button"
            onClick={send}
            className={`self-end mt-1 px-2 py-0.5 rounded-sm border transition ${
              canSend && chosen.length > 0
                ? "border-amber-500/30 bg-amber-500/10 text-amber-300 cursor-pointer hover:bg-amber-500/20"
                : "border-white/5 text-zinc-600 cursor-default"
            }`}
          >
            {canSend ? `Send ${chosen.length} of ${items.length}` : "Available when the session is idle"}
          </button>
        </div>
      )}
    </>
  );
}
