"use client";

import { useState } from "react";
import { sendMessageAction } from "@/lib/actions";

/** How long a button shows that its prompt was sent, or failed. */
const SHOW_RESULT_MS = 2000;
/**
 * After a prompt, no other suggested prompt goes to the same session for this long: the session
 * starts working (and the poll greys the buttons out) only a moment later. A second prompt's Enter
 * could otherwise answer a permission prompt the first one raised.
 */
export const SESSION_LOCK_MS = 5000;

/** Session pid → until when it takes no further suggested prompt. Shared by every button. */
const lockedUntil = new Map<number, number>();

/** Claims the session for one prompt, or returns false while another prompt holds it. */
export function claimSession(pid: number, now = Date.now()): boolean {
  if ((lockedUntil.get(pid) ?? 0) > now) return false;
  lockedUntil.set(pid, now + SESSION_LOCK_MS);
  return true;
}

/**
 * Types one prompt into a session for a suggested next action. It sends only while the session
 * can take a prompt, and one prompt per session at a time (across all its buttons): "sending"
 * until the request settles, then "sent" or "failed" for a moment.
 */
export function usePromptSender(pid: number | null | undefined, canSend: boolean) {
  const [state, setState] = useState<"ready" | "sending" | "sent" | "failed">("ready");

  const send = (message: string, onSent?: () => void) => {
    if (!canSend || !pid || state !== "ready" || !claimSession(pid)) return;
    setState("sending");
    sendMessageAction(pid, message).then(
      () => {
        setState("sent");
        setTimeout(() => setState("ready"), SHOW_RESULT_MS);
        onSent?.();
      },
      (err) => {
        // The prompt did not reach the session: free it for another try.
        lockedUntil.delete(pid);
        setState("failed");
        setTimeout(() => setState("ready"), SHOW_RESULT_MS);
        console.error("Prompt failed:", err);
      },
    );
  };

  return { state, send };
}
