import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { answer, buttonPayload, isStop, parseButton, parseRating, ratingOf, type Open } from "../../src/modules/feedback/domain.js";
import { scoreOf } from "../../src/modules/feedback/report.js";
import { ruleSentiment, ruleThemes, DEFAULT_THEMES } from "../../src/modules/feedback/rules.js";
import { metaTemplate, normalisePhone, SurveyIn } from "../../src/modules/surveys/schemas.js";

const open = (over: Partial<Open> = {}): Open => ({
  state: "invited",
  metric: "csat",
  language: "en",
  rating: null,
  comment: null,
  askHappy: "liked?",
  askUnhappy: "wrong?",
  thanks: "thanks",
  ...over,
});

describe("ratings", () => {
  it("maps scores to sides and to CSAT and NPS", () => {
    expect([3, 2, 1].map((s) => ratingOf("csat", s))).toEqual(["positive", "neutral", "negative"]);
    expect([10, 9, 8, 7, 6, 0].map((s) => ratingOf("nps", s))).toEqual([
      "positive",
      "positive",
      "neutral",
      "neutral",
      "negative",
      "negative",
    ]);
    expect(scoreOf("csat", { positive: 8, neutral: 1, negative: 1 })).toBe(80);
    expect(scoreOf("nps", { positive: 5, neutral: 3, negative: 2 })).toBe(30);
    expect(scoreOf("nps", { positive: 0, neutral: 0, negative: 2 })).toBe(-100);
    expect(scoreOf("csat", { positive: 0, neutral: 0, negative: 0 })).toBeNull();
  });

  it("reads typed ratings, and not numbers that start a sentence", () => {
    const nps = (t: string) => parseRating("nps", t);
    expect(nps("9")).toEqual({ score: 9, rest: null });
    expect(nps(" 9/10 ")).toEqual({ score: 9, rest: null });
    expect(nps("९")).toEqual({ score: 9, rest: null });
    expect(nps("10!")).toEqual({ score: 10, rest: null });
    expect(nps("7, box was torn")).toEqual({ score: 7, rest: "box was torn" });
    expect(nps("8 but delivery slow")).toEqual({ score: 8, rest: "but delivery slow" });
    expect(nps("0")).toEqual({ score: 0, rest: null });
    for (const t of ["2 din late aaya", "11", "100", "3 items missing", "great", ""]) expect(nps(t), t).toBeUndefined();
    expect(parseRating("csat", "Accha!")?.score).toBe(3);
    expect(parseRating("csat", "👎")?.score).toBe(1);
    expect(parseRating("csat", "good but late")).toBeUndefined();
  });

  it("accepts only its own button payloads", () => {
    expect(parseButton(buttonPayload(42, "bad"))).toEqual({ responseId: 42, score: 1 });
    for (const p of ["cp:42:great", "cp:x:bad", "Good", "cp:42:bad "]) expect(parseButton(p)).toBeUndefined();
  });
});

describe("opting out", () => {
  it("needs the whole message", () => {
    for (const t of ["STOP", "stop.", " Unsubscribe ", "band karo", "बंद करो"]) expect(isStop(t), t).toBe(true);
    for (const t of ["stop sending it in plastic", "don't stop", "non stop fun"]) expect(isStop(t), t).toBe(false);
  });
});

describe("the conversation", () => {
  it("asks by rating, then thanks once", () => {
    expect(answer(open(), { text: "Good", score: 3 })).toEqual({
      change: { state: "rated", score: 3, rating: "positive" },
      reply: "liked?",
    });
    expect(answer(open(), { text: "Bad", score: 1 }).reply).toBe("wrong?");
    expect(answer(open({ state: "rated", rating: "negative" }), { text: "box torn" })).toEqual({
      change: { state: "commented", comment: "box torn" },
      reply: "thanks",
    });
    expect(answer(open({ state: "commented", comment: "box torn" }), { text: "and late" })).toEqual({
      change: { comment: "box torn\nand late" },
      reply: null,
    });
  });
  it("lets a customer change their tap without asking the same thing twice", () => {
    expect(answer(open({ state: "rated", rating: "negative" }), { text: null, score: 2 }).reply).toBeNull();
    expect(answer(open({ state: "rated", rating: "negative" }), { text: null, score: 3 }).reply).toBe("liked?");
    expect(answer(open({ state: "commented", comment: "x" }), { text: "Good", score: 3 }).change).toEqual({});
  });
  it("takes a comment that skips the buttons, and asks for text when it gets a voice note", () => {
    expect(answer(open(), { text: "4 din late" })).toEqual({ change: { state: "commented", comment: "4 din late" }, reply: "thanks" });
    expect(answer(open({ metric: "nps" }), { text: "6, slow" }).change).toEqual({
      state: "commented",
      score: 6,
      rating: "negative",
      comment: "slow",
    });
    expect(answer(open(), { text: null }).reply).toMatch(/type it/);
  });
});

describe("word rules", () => {
  it("handles negation on either side and weighs what follows 'but'", () => {
    expect(ruleSentiment("not good")).toBe("negative");
    expect(ruleSentiment("accha nahi laga")).toBe("negative");
    expect(ruleSentiment("koi problem nahi")).toBe("positive");
    expect(ruleSentiment("Quality achhi par delivery late")).toBe("negative");
    expect(ruleSentiment("I ordered it for a friend")).toBe("neutral");
  });
  it("finds default and custom themes", () => {
    expect(ruleThemes("Box torn, refund chahiye", DEFAULT_THEMES)).toEqual(["packaging", "returns"]);
    expect(ruleThemes("The gift wrap was lovely", ["gift wrap", "price"])).toEqual(["gift wrap"]);
  });
  it("gets most of the labelled comments right (the README quotes this number)", () => {
    const set = z
      .array(z.object({ text: z.string(), sentiment: z.string() }))
      .parse(JSON.parse(readFileSync(new URL("../../eval/comments.json", import.meta.url), "utf8")));
    const wrong = set.filter((c) => ruleSentiment(c.text) !== c.sentiment);
    console.log(
      `word rules: ${set.length - wrong.length}/${set.length}`,
      wrong.map((w) => `${w.text} (${w.sentiment}, got ${ruleSentiment(w.text)})`),
    );
    expect((set.length - wrong.length) / set.length).toBeGreaterThanOrEqual(0.6);
  });
});

describe("surveys", () => {
  it("fills in defaults per language and builds the template Meta approves", () => {
    const s = SurveyIn.parse({ name: "Post-delivery", language: "hinglish", templateName: "order_feedback" });
    expect(s).toMatchObject({ metric: "csat", templateLanguage: "en", cooldownDays: 30 });
    const t = metaTemplate(s);
    expect(t).toMatchObject({ category: "UTILITY", components: [{ type: "BODY" }, { type: "BUTTONS" }] });
    expect(JSON.stringify(t)).toContain("Kharab");
    expect(metaTemplate(SurveyIn.parse({ name: "N", metric: "nps", templateName: "nps" })).components).toHaveLength(1);
  });
  it("rejects questions Meta would reject", () => {
    for (const question of ["How was it?", "{{1}}, how was {{2}} for you?", "Hi {{1}}, how was {{2}}", "Hi {{1}}, {{2}} {{3}} ok?"]) {
      const r = SurveyIn.safeParse({ name: "x", templateName: "t", question });
      expect(r.success, question).toBe(false);
    }
  });
  it("normalises phone numbers", () => {
    expect(normalisePhone("98765 43210")).toBe("919876543210");
    expect(normalisePhone("09876543210")).toBe("919876543210");
    expect(normalisePhone("+91 98765-43210")).toBe("919876543210");
    expect(normalisePhone("+44 7700 900123")).toBe("447700900123");
    for (const bad of ["12345", "phone", "", "1234567890", "+9876543210"]) expect(normalisePhone(bad), bad).toBeUndefined();
  });
});
