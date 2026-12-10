import { describe, expect, it } from "vitest";
import { bestLines, figures, parseAnswer } from "../src/lib/citations.js";

const passages = [
  "Termination\nEither party may terminate with 90 days written notice.\nNotice must be sent by email.",
  "Fees\nGold support | $1,200 | monthly\nSilver support | $600 | monthly",
];

describe("parseAnswer", () => {
  it("maps markers to sources and picks the supporting lines", () => {
    const r = parseAnswer("You need to give 90 days written notice [1]. Gold support costs $1,200 per month [2].", passages);
    expect(r.citedCount).toBe(2);
    expect(r.segments[0].citations).toEqual([
      { source: 0, quote: "Either party may terminate with 90 days written notice." },
    ]);
    expect(r.segments[1].citations[0].quote).toContain("Gold support | $1,200");
    expect(r.unverifiedCount).toBe(0);
  });

  it("flags a figure that is not in the cited passage", () => {
    const r = parseAnswer("The notice period is 60 days [1].", passages);
    expect(r.segments[0].unverified).toEqual(["60"]);
    expect(r.unverifiedCount).toBe(1);
  });

  it("accepts figures written with or without thousands separators", () => {
    const r = parseAnswer("Gold costs $1200 a month [2].", passages);
    expect(r.unverifiedCount).toBe(0);
  });

  it("collects figures stated without any citation", () => {
    const r = parseAnswer("| Pallet | 6.50 |\n| Gold | 1,200 [2] |", passages);
    expect(r.uncitedFigures).toEqual(["6.50"]);
  });

  it("drops citations to sources that were not provided", () => {
    const r = parseAnswer("Something [7]. Another thing [1, 7].", passages);
    expect(r.invalidCitations).toEqual([7]);
    expect(r.segments.flatMap((s) => s.citations.map((c) => c.source))).toEqual([0]);
  });

  it("accepts the 【n】 citation style some models use", () => {
    const r = parseAnswer("Notice is 90 days【1】. Gold is $1,200【2†L2-L3】.", passages);
    expect(r.segments.filter((s) => s.citations.length).map((s) => s.citations.map((c) => c.source))).toEqual([[0], [1]]);
  });

  it("joins adjacent markers onto the same text", () => {
    const r = parseAnswer("Both plans are monthly [1] [2].", passages);
    expect(r.segments[0].citations.map((c) => c.source)).toEqual([0, 1]);
  });

  it("ignores markdown links and leaves uncited text as one segment", () => {
    const r = parseAnswer("See [1](http://x.y) for more. No citation here.", passages);
    expect(r.citedCount).toBe(0);
    expect(r.segments).toHaveLength(1);
  });
});

describe("helpers", () => {
  it("extracts meaningful figures", () => {
    expect(figures("Pay $1,200 by 2024-03-15, i.e. 15% within 3 days")).toEqual(["1200", "2024", "03", "15"]);
  });
  it("returns no lines when nothing matches", () => {
    expect(bestLines("bananas", passages[0])).toBe("");
  });
});
