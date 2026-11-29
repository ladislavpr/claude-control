import { describe, expect, it } from "vitest";
import { tooltipShift } from "./tooltip-position";

describe("tooltipShift", () => {
  it("leaves a tooltip that fits where it is", () => {
    expect(tooltipShift(500, 200, 1000)).toBe(0);
  });

  it("moves a tooltip that would cross the left edge to the right", () => {
    // Centered at 50, a 200 px tooltip starts at -50: move it to start at the 8 px margin.
    expect(tooltipShift(50, 200, 1000)).toBe(58);
  });

  it("moves a tooltip that would cross the right edge to the left", () => {
    // Centered at 950, it ends at 1050: move it to end at 992.
    expect(tooltipShift(950, 200, 1000)).toBe(-58);
  });

  it("keeps the left edge in view when the tooltip is wider than the window", () => {
    expect(tooltipShift(100, 600, 500)).toBe(208);
  });
});
