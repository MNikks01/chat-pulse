import { z } from "zod";
import type { Choice, Language, Metric } from "../feedback/domain.js";
import { DEFAULT_THEMES } from "../feedback/rules.js";

const line = (max: number) => z.string().trim().min(1).max(max);

export const BrandIn = z.object({
  name: line(100),
  waPhoneNumberId: z
    .string()
    .regex(/^\d{5,30}$/, "must be the numeric phone number ID from Meta")
    .nullable(),
});

const DEFAULTS: Record<Language, Record<Metric, string> & { askHappy: string; askUnhappy: string; thanks: string }> = {
  en: {
    csat: "Hi {{1}}, your order {{2}} has been delivered. How was it?",
    nps: "Hi {{1}}, your order {{2}} has been delivered. From 0 to 10, how likely are you to recommend us to a friend? Reply with a number.",
    askHappy: "Great to hear! What did you like most?",
    askUnhappy: "Sorry to hear that. What went wrong?",
    thanks: "Thank you, we have passed this on to the team. Reply STOP if you don't want these messages.",
  },
  hi: {
    csat: "नमस्ते {{1}}, आपका ऑर्डर {{2}} डिलीवर हो गया है। कैसा रहा?",
    nps: "नमस्ते {{1}}, आपका ऑर्डर {{2}} डिलीवर हो गया है। 0 से 10 में, आप हमें किसी दोस्त को कितना सुझाएँगे? एक नंबर भेजें।",
    askHappy: "जानकर अच्छा लगा! सबसे अच्छा क्या लगा?",
    askUnhappy: "माफ़ कीजिए। क्या दिक्कत हुई?",
    thanks: "धन्यवाद, हमने यह टीम तक पहुँचा दिया है। ये मैसेज नहीं चाहिए तो STOP लिखें।",
  },
  hinglish: {
    csat: "Hi {{1}}, aapka order {{2}} deliver ho gaya hai. Kaisa raha?",
    nps: "Hi {{1}}, aapka order {{2}} deliver ho gaya hai. 0 se 10 mein, aap humein kisi dost ko kitna recommend karenge? Ek number bhejiye.",
    askHappy: "Sunkar accha laga! Sabse accha kya laga?",
    askUnhappy: "Sorry! Kya problem hui?",
    thanks: "Thank you, humne team tak pahuncha diya hai. Yeh messages nahi chahiye to STOP likhein.",
  },
};
export const BUTTONS: Record<Language, Record<Choice, string>> = {
  en: { good: "😀 Good", okay: "😐 Okay", bad: "🙁 Bad" },
  hi: { good: "😀 अच्छा", okay: "😐 ठीक", bad: "🙁 खराब" },
  hinglish: { good: "😀 Accha", okay: "😐 Theek", bad: "🙁 Kharab" },
};

export const SurveyIn = z
  .object({
    name: line(100),
    metric: z.enum(["csat", "nps"]).default("csat"),
    language: z.enum(["en", "hi", "hinglish"]).default("en"),
    templateName: z.string().regex(/^[a-z0-9_]{1,512}$/, "use lower-case letters, digits and _, as Meta does"),
    templateLanguage: z
      .string()
      .regex(/^[a-z]{2,3}(_[A-Z]{2})?$/, "use a Meta language code such as en, en_US or hi")
      .optional(),
    // Meta approves a feedback template as "utility" only if it names the order, and no template may end in a variable.
    question: line(1024)
      .refine((q) => q.includes("{{1}}") && q.includes("{{2}}"), "must contain {{1}} (the customer's name) and {{2}} (the order)")
      .refine((q) => !/^\{\{|\}\}$/.test(q), "cannot start or end with a variable")
      .refine((q) => !/\{\{(?![12]\}\})/.test(q), "can only use {{1}} and {{2}}")
      .optional(),
    askHappy: line(500).optional(),
    askUnhappy: line(500).optional(),
    thanks: line(500).optional(),
    themes: z
      .array(
        z
          .string()
          .trim()
          .toLowerCase()
          .regex(/^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} &/-]{0,39}$/u, "use up to 40 letters, digits and spaces"),
      )
      .min(1)
      .max(20)
      .default(DEFAULT_THEMES)
      .transform((t) => [...new Set(t)]),
    cooldownDays: z.number().int().min(0).max(365).default(30),
  })
  .transform((s) => {
    const d = DEFAULTS[s.language];
    return {
      ...s,
      templateLanguage: s.templateLanguage ?? (s.language === "hi" ? "hi" : "en"),
      question: s.question ?? d[s.metric],
      askHappy: s.askHappy ?? d.askHappy,
      askUnhappy: s.askUnhappy ?? d.askUnhappy,
      thanks: s.thanks ?? d.thanks,
    };
  });
export type SurveyIn = z.infer<typeof SurveyIn>;

export const InvitesIn = z.object({
  customers: z
    .array(z.object({ phone: z.string().max(30), name: z.string().trim().max(60).optional(), ref: line(60) }))
    .min(1)
    .max(500),
  /** Ask later, for example two days after delivery. */
  sendAt: z.iso
    .datetime({ offset: true })
    .refine((t) => Date.parse(t) < Date.now() + 30 * 86_400_000, "must be within 30 days")
    .optional(),
});

/** Digits with a country code. A bare 10-digit Indian mobile gets 91; anything else must bring its own code. */
export function normalisePhone(raw: string): string | undefined {
  if (!/^\+?[\d\s()-]+$/.test(raw.trim())) return undefined;
  const d = raw.replace(/\D/g, "");
  if (/^0?[6-9]\d{9}$/.test(d) && !raw.trim().startsWith("+")) return `91${d.slice(-10)}`;
  return /^[1-9]\d{9,14}$/.test(d) && d.length > 10 ? d : undefined;
}

/** The template to submit to Meta for approval, as its message_templates API takes it. */
export function metaTemplate(s: Pick<SurveyIn, "templateName" | "templateLanguage" | "question" | "metric" | "language">) {
  return {
    name: s.templateName,
    language: s.templateLanguage,
    category: "UTILITY",
    components: [
      { type: "BODY", text: s.question, example: { body_text: [["Priya", "#1042"]] } },
      ...(s.metric === "csat"
        ? [{ type: "BUTTONS", buttons: Object.values(BUTTONS[s.language]).map((text) => ({ type: "QUICK_REPLY", text })) }]
        : []),
    ],
  };
}
