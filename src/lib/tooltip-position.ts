/** Space kept between a tooltip and the window edge. */
export const TOOLTIP_EDGE_MARGIN_PX = 8;

/**
 * How far to move a tooltip centered over its anchor so it stays inside the window: 0 when it
 * fits, positive to move it right, negative to move it left. A tooltip wider than the window
 * keeps its left edge in view.
 */
export function tooltipShift(
  anchorCenterX: number,
  tooltipWidth: number,
  viewportWidth: number,
  margin = TOOLTIP_EDGE_MARGIN_PX,
): number {
  const left = anchorCenterX - tooltipWidth / 2;
  const overflowRight = left + tooltipWidth - (viewportWidth - margin);
  if (overflowRight > 0) return Math.max(margin - left, -overflowRight);
  return Math.max(0, margin - left);
}
