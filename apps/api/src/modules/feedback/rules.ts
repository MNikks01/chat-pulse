import type { Tone } from "./domain.js";

// The fallback when Claude is off or failing: word lists for English, Hindi and Hinglish, with negation that can come
// before ("not good") or after ("accha nahi").
const words = (s: string) => new Set(s.trim().split(/\s+/));
const POSITIVE = words(`
  good great excellent amazing awesome love loved lovely nice best perfect happy fast quick fresh satisfied recommend worth smooth helpful thanks superb soft comfortable beautiful
  accha acha achha acchi achi achhi acche badhiya badiya mast pasand khush shandar zabardast sahi vasool
  अच्छा अच्छी अच्छे बढ़िया पसंद खुश शानदार मस्त सही धन्यवाद`);
const NEGATIVE = words(`
  bad poor worst terrible horrible awful late delay delayed slow broken broke damaged torn leaked leaking wrong missing waste useless defective dirty fake rude expensive overpriced disappointed disappointing unhappy refund problem problems complaint complaints issue issues never worse tight loose faded smell cheap
  kharab bekar bekaar bakwas bura buri ganda gandi ghatiya toota tuta toot tut phata der mehnga mehenga barbad galat dhokha pareshan badtameezi patla
  खराब ख़राब बेकार बुरा बुरी घटिया टूटा टूटी देर लेट महंगा बर्बाद गलत परेशान गंदा फटा रिफंड`);
const NEGATORS = words("not no never without isn't wasn't don't didn't doesn't cannot can't nahi nahin nhi nai mat नहीं नही मत");
const CONTRAST = words("but however par lekin magar पर लेकिन मगर");

export const tokens = (text: string) =>
  text
    .toLowerCase()
    .replaceAll("’", "'")
    .split(/[^\p{L}\p{M}\p{N}']+/u)
    .filter(Boolean);

export function ruleSentiment(text: string): Tone {
  const t = tokens(text);
  let score = 0;
  let weight = 1;
  t.forEach((w, i) => {
    // What comes after "but" is usually the point.
    if (CONTRAST.has(w)) weight = 2;
    const value = POSITIVE.has(w) ? 1 : NEGATIVE.has(w) ? -1 : 0;
    if (value === 0) return;
    const negated = [t[i - 2], t[i - 1], t[i + 1]].some((n) => n !== undefined && n !== w && NEGATORS.has(n));
    score += (negated ? -value : value) * weight;
  });
  return score > 0 ? "positive" : score < 0 ? "negative" : "neutral";
}

/** Words for the default themes. A brand's own theme is matched by its name. */
const THEME_WORDS: Record<string, Set<string>> = {
  delivery: words("delivery deliver delivered courier late delay delayed arrived shipping der aaya pahuncha डिलीवरी देर लेट समय"),
  packaging: words("packaging packing package box torn leaked leaking sealed dabba पैकिंग डिब्बा"),
  "product quality": words(
    "quality broken broke damaged defective fabric kapda material toota toot tut kharab patla fake क्वालिटी खराब टूटा कपड़ा",
  ),
  "size or fit": words("size fit fitting tight loose small large chhota bada साइज छोटा बड़ा"),
  price: words("price expensive overpriced cheap mehnga mehenga paisa paise rupee rupees worth महंगा पैसे कीमत"),
  support: words("support care service staff rude phone call helpful badtameezi reply सर्विस"),
  returns: words("return refund exchange replace replacement wapas रिफंड वापस"),
};
export const DEFAULT_THEMES = Object.keys(THEME_WORDS);

export function ruleThemes(text: string, themes: readonly string[]): string[] {
  const t = new Set(tokens(text));
  return themes.filter((theme) => [...(THEME_WORDS[theme] ?? tokens(theme))].some((w) => t.has(w)));
}
