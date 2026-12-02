import type { PrStatus } from "./types";

/** Merged or closed PRs a card shows as badges; later ones collapse into one "+n" chip. */
export const DONE_PRS_SHOWN = 2;

/**
 * Splits a session's PRs (most relevant first) into the ones its card shows as badges, every open
 * one and the first merged or closed ones, and the rest. Both keep the given order.
 */
export function splitCardPrs<T extends { status: Pick<PrStatus, "state"> }>(
  prs: T[],
  doneShown = DONE_PRS_SHOWN,
): { shown: T[]; hidden: T[] } {
  const shown: T[] = [];
  const hidden: T[] = [];
  let done = 0;
  for (const pr of prs) {
    if (pr.status.state === "OPEN" || done++ < doneShown) shown.push(pr);
    else hidden.push(pr);
  }
  return { shown, hidden };
}
