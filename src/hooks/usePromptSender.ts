"use client";

import { useState } from "react";
import { sendMessageAction } from "@/lib/actions";

/** How long a button shows that its prompt was sent. */
const SENT_FOR_MS = 2000;

/**
 * Types one prompt into a session for a suggested next action. It sends only while the session
 * can take a prompt, and only once at a time: "sending" until the request settles, then "sent" for
 * a moment, so a double click (or Space on the still-focused button) does not type it twice.
 */
export function usePromptSender(pid: number | null | undefined, canSend: boolean) {
  const [state, setState] = useState<"ready" | "sending" | "sent">("ready");

  const send = (message: string, onSent?: () => void) => {
    if (!canSend || !pid || state !== "ready") return;
    setState("sending");
    sendMessageAction(pid, message).then(
      () => {
        onSent?.();
        setState("sent");
        setTimeout(() => setState("ready"), SENT_FOR_MS);
      },
      (err) => {
        setState("ready");
        console.error("Prompt failed:", err);
      },
    );
  };

  return { state, send };
}
