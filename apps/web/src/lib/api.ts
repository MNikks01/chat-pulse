import { z } from "zod";

const Env = z.object({
  API_URL: z.string().url().default("http://localhost:3000"),
  /** The team's API key. Read only on the server: pages and server actions call the API, the browser never does. */
  WEB_API_KEY: z.string().min(1).optional(),
});
const env = () => Env.parse({ API_URL: process.env.API_URL || undefined, WEB_API_KEY: process.env.WEB_API_KEY || undefined });

export const Id = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);

export const Tone = z.enum(["positive", "neutral", "negative"]);
export type Tone = z.infer<typeof Tone>;
const Metric = z.enum(["csat", "nps"]);
const Tones = z.object({ positive: z.number(), neutral: z.number(), negative: z.number() });
export type Tones = z.infer<typeof Tones>;

export const ResponseSummarySchema = z.object({
  id: z.number(),
  survey: z.object({ id: z.number(), name: z.string(), metric: Metric }),
  customer: z.object({ name: z.string().nullable(), phone: z.string() }),
  ref: z.string(),
  state: z.enum(["invited", "rated", "commented"]),
  score: z.number().nullable(),
  rating: Tone.nullable(),
  comment: z.string().nullable(),
  sentiment: Tone.nullable(),
  themes: z.array(z.string()),
  gist: z.string().nullable(),
  analysedBy: z.enum(["claude", "rules", "person"]).nullable(),
  delivery: z.string().nullable(),
  invitedAt: z.string(),
  answeredAt: z.string().nullable(),
});
export type ResponseSummary = z.infer<typeof ResponseSummarySchema>;
export const ResponseListSchema = z.object({ responses: z.array(ResponseSummarySchema) });
export const ResponseSchema = ResponseSummarySchema.extend({
  surveyThemes: z.array(z.string()),
  conversation: z.array(
    z.object({
      direction: z.enum(["in", "out"]),
      text: z.string(),
      status: z.string().nullable(),
      error: z.string().nullable(),
      at: z.string(),
    }),
  ),
});

const SurveySummarySchema = z.object({
  id: z.number(),
  name: z.string(),
  metric: Metric,
  language: z.enum(["en", "hi", "hinglish"]),
  templateName: z.string(),
  question: z.string(),
  askHappy: z.string(),
  askUnhappy: z.string(),
  thanks: z.string(),
  themes: z.array(z.string()),
  cooldownDays: z.number(),
});
export const SurveyListSchema = z.object({ surveys: z.array(SurveySummarySchema) });
export const SurveySchema = SurveySummarySchema.extend({ template: z.record(z.string(), z.unknown()) });
export const BrandSchema = z.object({ name: z.string().nullable(), waPhoneNumberId: z.string().nullable() });
export const InviteResultSchema = z.object({
  invited: z.number(),
  optedOut: z.number(),
  alreadyAsked: z.number(),
  coolingDown: z.number(),
  repeated: z.number(),
  invalidRows: z.array(z.number()),
});

export const ReportSchema = z.object({
  days: z.number(),
  funnel: z.object({ invited: z.number(), delivered: z.number(), read: z.number(), answered: z.number(), commented: z.number() }),
  score: z.object({ metric: Metric, value: z.number().nullable(), ratings: Tones }),
  sentiment: Tones,
  mismatched: z.number(),
  corrected: z.number(),
  themes: z.array(Tones.extend({ theme: z.string() })),
  trend: z.array(Tones.extend({ day: z.string() })),
  optedOut: z.number(),
});

const ErrorBody = z.object({
  error: z.string(),
  issues: z.object({ formErrors: z.array(z.string()), fieldErrors: z.record(z.string(), z.array(z.string())) }).optional(),
});

export class NotConfigured extends Error {}
export const configured = () => Boolean(env().WEB_API_KEY);

async function call(path: string, init: RequestInit, fetchImpl: typeof fetch): Promise<Response> {
  const { API_URL, WEB_API_KEY } = env();
  if (!WEB_API_KEY) throw new NotConfigured("WEB_API_KEY is not set");
  return fetchImpl(new URL(path, API_URL), {
    ...init,
    cache: "no-store",
    signal: AbortSignal.timeout(5_000),
    headers: { authorization: `Bearer ${WEB_API_KEY}`, "content-type": "application/json", ...init.headers },
  });
}

/** Server-side GET validated against the contract above, so API drift fails here, not as a broken page. Null on 404. */
export async function apiGet<T>(path: string, schema: z.ZodType<T>, fetchImpl: typeof fetch = fetch): Promise<T | null> {
  const res = await call(path, {}, fetchImpl);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`API ${res.status} for ${path}`);
  return schema.parse(await res.json());
}

export async function apiPost(
  path: string,
  body: unknown,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; data: unknown } | { ok: false; error: string }> {
  return send("POST", path, body, fetchImpl);
}

export function apiPut(path: string, body: unknown, fetchImpl: typeof fetch = fetch) {
  return send("PUT", path, body, fetchImpl);
}

/** A write for server actions. A 4xx comes back as its message so the form can show it; 5xx throws. */
async function send(
  method: "POST" | "PUT",
  path: string,
  body: unknown,
  fetchImpl: typeof fetch,
): Promise<{ ok: true; data: unknown } | { ok: false; error: string }> {
  const res = await call(path, { method, body: JSON.stringify(body) }, fetchImpl);
  if (res.ok) return { ok: true, data: res.status === 204 ? null : await res.json() };
  if (res.status >= 500) throw new Error(`API ${res.status} for ${path}`);
  const parsed = ErrorBody.safeParse(await res.json().catch(() => null));
  if (!parsed.success) return { ok: false, error: `Request failed (${res.status})` };
  // A validation 400 names the fields at fault, e.g. "mobile: Invalid".
  const { error, issues } = parsed.data;
  const details = [...(issues?.formErrors ?? []), ...Object.entries(issues?.fieldErrors ?? {}).map(([f, ms]) => `${f}: ${ms.join(", ")}`)];
  return { ok: false, error: details.length ? details.join("; ") : error };
}
