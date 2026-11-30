import { mutate } from "swr";

const REFRESH_DELAYS = [300, 700, 1200, 2000, 3000];

/** Burst SWR revalidations to catch backend state changes quickly after an action. */
export function refreshAfterAction() {
  for (const ms of REFRESH_DELAYS) {
    setTimeout(() => mutate("/api/sessions"), ms);
  }
}

/** Send a keystroke to a Claude session via the API, then refresh. */
export async function sendKeystrokeAction(pid: number, keystroke: string) {
  const response = await fetch("/api/actions/open", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "send-keystroke", pid, keystroke }),
  });
  if (!response.ok) throw new Error(`Keystroke failed: ${response.status}`);
  refreshAfterAction();
}

/** Long enough to find the terminal and type (AppleScript can be slow), short enough to unstick a button. */
const SEND_TIMEOUT_MS = 15_000;

/**
 * Type a suggested prompt into a Claude session via the API, then refresh. The prompt must be one
 * line: in a terminal, a newline would submit the part before it as a prompt of its own.
 */
export async function sendMessageAction(pid: number, message: string) {
  if (/[\r\n]/.test(message)) throw new Error("A suggested prompt must be a single line");
  const response = await fetch("/api/actions/open", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "send-message", pid, message }),
    signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Message failed: ${response.status}`);
  refreshAfterAction();
}

/** Open a URL in the configured browser (reusing its tab when open); window.open if that fails. */
export function openUrl(url: string): void {
  fetch("/api/actions/open", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "open-url", url }),
  }).catch(() => window.open(url, "_blank"));
}
