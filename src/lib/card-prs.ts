import type { PrStatus } from "./types";

/** Merged or closed PRs a card shows as badges; later ones fold into one "+n" chip. */
const DONE_PRS_SHOWN = 2;

/**
 * Splits a session's PRs (most relevant first) into the ones its card shows as badges, every open
 * one and the first merged or closed ones, and the rest. Both keep the given order.
 */
export function splitCardPrs<T extends { status: Pick<PrStatus, "state"> }>(prs: T[]): { shown: T[]; hidden: T[] } {
  const shown: T[] = [];
  const hidden: T[] = [];
  let doneShown = 0;
  for (const pr of prs) {
    if (pr.status.state === "OPEN") {
      shown.push(pr);
    } else if (doneShown < DONE_PRS_SHOWN) {
      shown.push(pr);
      doneShown++;
    } else {
      hidden.push(pr);
    }
  }
  return { shown, hidden };
}
