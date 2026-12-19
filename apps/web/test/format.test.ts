import { describe, expect, it } from "vitest";
import { day, parseRows, percent, ratingText, scoreText, when } from "@/lib/format";

describe("format", () => {
  it("shows Indian time, shares and scores", () => {
    expect(when("2026-12-10T12:30:00Z")).toMatch(/10 Dec.*6:00/);
    expect(day("2026-12-10")).toBe("10 Dec");
    expect([percent(1, 3), percent(0, 0)]).toEqual(["33%", "—"]);
    expect([scoreText("csat", 80), scoreText("nps", 30), scoreText("nps", -5), scoreText("nps", null)]).toEqual(["80%", "+30", "-5", "—"]);
    expect([ratingText("csat", 1), ratingText("csat", 3), ratingText("nps", 0)]).toEqual(["Bad", "Good", "0/10"]);
  });
  it("reads pasted customers, with commas or tabs", () => {
    expect(parseRows("98765 43210, #1, Priya\n\n9876500000\t#2\n").rows).toEqual([
      { phone: "98765 43210", ref: "#1", name: "Priya" },
      { phone: "9876500000", ref: "#2" },
    ]);
    expect(parseRows("98765 43210, #1\n9876500000").error).toMatch(/Line 2/);
    expect(parseRows(" \n").error).toMatch(/at least one/);
  });
});
