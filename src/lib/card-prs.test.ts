import { describe, expect, it } from "vitest";
import { splitCardPrs } from "./card-prs";

const pr = (url: string, state: "OPEN" | "MERGED" | "CLOSED") => ({ url, status: { state } });
const urls = (prs: { url: string }[]) => prs.map((p) => p.url);

describe("splitCardPrs", () => {
  it("shows every open PR, however many", () => {
    const prs = Array.from({ length: 8 }, (_, i) => pr(`open-${i}`, "OPEN"));

    expect(splitCardPrs(prs)).toEqual({ shown: prs, hidden: [] });
  });

  it("shows the first merged or closed PRs and hides the later ones, keeping the order", () => {
    const { shown, hidden } = splitCardPrs([
      pr("m1", "MERGED"),
      pr("o1", "OPEN"),
      pr("c1", "CLOSED"),
      pr("m2", "MERGED"),
      pr("o2", "OPEN"),
      pr("m3", "MERGED"),
    ]);

    expect(urls(shown)).toEqual(["m1", "o1", "c1", "o2"]);
    expect(urls(hidden)).toEqual(["m2", "m3"]);
  });
});
