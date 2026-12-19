export type Metric = "csat" | "nps";
export type Tone = "positive" | "neutral" | "negative";
export type State = "invited" | "rated" | "commented";
export type Language = "en" | "hi" | "hinglish";

/** The three buttons on a CSAT invitation, in template order. The score is what is stored. */
export const CHOICES = [
  { key: "good", score: 3 },
  { key: "okay", score: 2 },
  { key: "bad", score: 1 },
] as const;
export type Choice = (typeof CHOICES)[number]["key"];

/** CSAT: 3 good, 2 okay, 1 bad. NPS: 9 to 10 promoter, 7 to 8 passive, 0 to 6 detractor. */
export function ratingOf(metric: Metric, score: number): Tone {
  if (metric === "csat") return score === 3 ? "positive" : score === 2 ? "neutral" : "negative";
  return score >= 9 ? "positive" : score >= 7 ? "neutral" : "negative";
}

/** Button payloads carry the response id, so a late tap rates the order it was asked about, not the newest one. */
export const buttonPayload = (responseId: number, choice: Choice) => `cp:${responseId}:${choice}`;
export function parseButton(payload: string): { responseId: number; score: number } | undefined {
  const m = /^cp:(\d{1,15}):(good|okay|bad)$/.exec(payload);
  return m ? { responseId: Number(m[1]), score: CHOICES.find((c) => c.key === m[2])!.score } : undefined;
}

const STOP = new Set(["stop", "unsubscribe", "stop all", "opt out", "band karo", "bandh karo", "mat bhejo", "बंद करो", "बंद करें", "मत भेजो"]);
const plain = (s: string) =>
  s
    .toLowerCase()
    .replace(/[.!,।]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
/** The whole message must be the request: "stop sending it in plastic" is feedback, not an opt-out. */
export const isStop = (text: string) => STOP.has(plain(text));

const WORDS: Record<Choice, Set<string>> = {
  good: new Set(["good", "great", "excellent", "accha", "acha", "achha", "badhiya", "mast", "अच्छा", "बढ़िया", "👍", "😀", "😊", "😍"]),
  okay: new Set(["ok", "okay", "average", "theek", "thik", "theek hai", "thik hai", "ठीक", "ठीक है", "😐"]),
  bad: new Set(["bad", "poor", "worst", "kharab", "bura", "bekar", "खराब", "बुरा", "बेकार", "👎", "🙁", "😡", "😠"]),
};
const digits = (s: string) => s.replace(/[०-९]/g, (d) => String("०१२३४५६७८९".indexOf(d)));

/**
 * Reads a typed rating. NPS takes "9", "9/10" or "९", with a comment after punctuation or "but": "7, box was torn".
 * A number that runs into words is not a rating: "2 din late aaya" means two days late.
 */
export function parseRating(metric: Metric, text: string): { score: number; rest: string | null } | undefined {
  if (metric === "csat") {
    const choice = CHOICES.find((c) => WORDS[c.key].has(plain(text)));
    return choice && { score: choice.score, rest: null };
  }
  const m =
    /^(\d{1,2})(?:\s*(?:\/|out of)\s*10)?(?:\s*$|\s*[,.:;!\n-]+\s*|\s+(?=(?:but|par|lekin|magar|because|kyunki|पर|लेकिन)\s))([\s\S]*)$/i.exec(
      digits(text).trim(),
    );
  if (!m || Number(m[1]) > 10) return undefined;
  return { score: Number(m[1]), rest: m[2]!.trim() || null };
}

export interface Prompts {
  askHappy: string;
  askUnhappy: string;
  thanks: string;
}
export interface Open extends Prompts {
  state: State;
  metric: Metric;
  language: Language;
  rating: Tone | null;
  comment: string | null;
}
export interface Change {
  state?: State;
  score?: number;
  rating?: Tone;
  comment?: string;
}

export const MAX_COMMENT = 4_000;
const TYPE_IT: Record<Language, string> = {
  en: "Sorry, I can only read text here. Could you type it in a line?",
  hi: "माफ़ कीजिए, मैं यहाँ सिर्फ़ लिखा हुआ पढ़ सकता हूँ। क्या आप एक लाइन में लिख सकते हैं?",
  hinglish: "Sorry, main yahan sirf text padh sakta hoon. Ek line mein likh denge?",
};

/**
 * One customer message against one open survey: what to store and what to answer. A customer who skips the buttons
 * and just writes what happened is not asked to rate first: the comment is the feedback.
 */
export function answer(open: Open, m: { text: string | null; score?: number | undefined }): { change: Change; reply: string | null } {
  const ask = (r: Tone) => (r === "positive" ? open.askHappy : open.askUnhappy);
  const rate = (score: number) => {
    const rating = ratingOf(open.metric, score);
    // Changing a tap from bad to okay gets the same question, so it is not asked twice.
    const asked = open.rating !== null && ask(open.rating) === ask(rating);
    return { change: { state: "rated", score, rating } satisfies Change, reply: asked ? null : ask(rating) };
  };
  if (open.state !== "commented") {
    if (m.score !== undefined) return rate(m.score);
    if (m.text === null) return { change: {}, reply: TYPE_IT[open.language] };
    const typed = parseRating(open.metric, m.text);
    if (typed && typed.rest === null) return rate(typed.score);
    const comment = (typed?.rest ?? m.text).slice(0, MAX_COMMENT);
    const rated = typed ? { score: typed.score, rating: ratingOf(open.metric, typed.score) } : {};
    return { change: { state: "commented", comment, ...rated }, reply: open.thanks };
  }
  // People send one thought over several messages. Each is added; the thank-you is sent once.
  if (m.text === null || m.score !== undefined) return { change: {}, reply: null };
  return { change: { comment: `${open.comment ?? ""}\n${m.text}`.trim().slice(0, MAX_COMMENT) }, reply: null };
}
