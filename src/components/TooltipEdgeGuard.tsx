"use client";

import { useEffect } from "react";
import { tooltipShift } from "@/lib/tooltip-position";

/**
 * Keeps the CSS tooltips (`.has-tooltip`, text in `data-tip`) inside the window: on hover, it
 * measures the tooltip and sets `--tip-shift`, which globals.css adds to its centering.
 */
export function TooltipEdgeGuard() {
  useEffect(() => {
    function handleMouseOver(e: MouseEvent) {
      const anchor = e.target instanceof Element ? e.target.closest<HTMLElement>(".has-tooltip") : null;
      if (!anchor) return;
      const rect = anchor.getBoundingClientRect();
      const width = parseFloat(getComputedStyle(anchor, "::after").width);
      if (!Number.isFinite(width)) return;
      const shift = tooltipShift(rect.left + rect.width / 2, width, document.documentElement.clientWidth);
      anchor.style.setProperty("--tip-shift", `${shift}px`);
    }
    document.addEventListener("mouseover", handleMouseOver);
    return () => document.removeEventListener("mouseover", handleMouseOver);
  }, []);
  return null;
}
