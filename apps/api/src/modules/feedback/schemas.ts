import { z } from "zod";
import { PageQuery } from "../../lib/params.js";

const Tone = z.enum(["positive", "neutral", "negative"]);
export const ResponseQuery = PageQuery.extend({
  survey: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  sentiment: Tone.optional(),
  theme: z.string().max(60).optional(),
  commented: z.stringbool().default(false),
  mismatch: z.stringbool().default(false),
});
export type ResponseQuery = z.infer<typeof ResponseQuery>;
export const ReportQuery = z.object({ days: z.coerce.number().int().min(1).max(365).default(30) });
export const LabelIn = z.object({ sentiment: Tone, themes: z.array(z.string().max(60)).max(20).default([]) });
