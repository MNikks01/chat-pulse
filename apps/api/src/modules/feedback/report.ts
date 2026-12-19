import type pg from "pg";
import type { Metric, Tone } from "./domain.js";

type Tones = Record<Tone, number>;
export interface Report {
  days: number;
  funnel: { invited: number; delivered: number; read: number; answered: number; commented: number };
  /** CSAT: the share who said good, in percent. NPS: promoters minus detractors, -100 to 100. Null with no ratings. */
  score: { metric: Metric; value: number | null; ratings: Tones };
  sentiment: Tones;
  /** Comments where the rating and the words disagree. */
  mismatched: number;
  /** Of the labels a machine made, how many a person has changed. */
  corrected: number;
  themes: ({ theme: string } & Tones)[];
  /** One entry per day (India time) with answers, oldest first. */
  trend: ({ day: string } & Tones)[];
  optedOut: number;
}

const count = (where: string) => `count(*) FILTER (WHERE ${where})::int`;
const tones = (column: string) =>
  (["positive", "neutral", "negative"] as const).map((t) => `${count(`${column} = '${t}'`)} AS ${t}`).join(", ");

export function scoreOf(metric: Metric, r: Tones): number | null {
  const n = r.positive + r.neutral + r.negative;
  if (n === 0) return null;
  return Math.round(((r.positive - (metric === "nps" ? r.negative : 0)) / n) * 100);
}

/** One survey's numbers over the invitations sent in the last `days` days. */
export async function surveyReport(pool: pg.Pool, owner: number, survey: { id: number; metric: Metric }, days: number): Promise<Report> {
  const cohort = "r.survey_id = $1 AND r.invited_at BETWEEN now() - make_interval(days => $2) AND now()";
  const args = [survey.id, days];
  const [totals, themes, trend, out] = await Promise.all([
    pool.query<Report["funnel"] & { mismatched: number; corrected: number; rp: number; ro: number; rn: number } & Tones>(
      `SELECT count(*)::int AS invited, ${count("o.status IN ('delivered', 'read') OR r.state <> 'invited'")} AS delivered,
              ${count("o.status = 'read' OR r.state <> 'invited'")} AS read, ${count("r.state <> 'invited'")} AS answered,
              ${count("r.comment IS NOT NULL")} AS commented,
              ${count("r.rating = 'positive'")} AS rp, ${count("r.rating = 'neutral'")} AS ro, ${count("r.rating = 'negative'")} AS rn,
              ${tones("r.sentiment")},
              ${count("(r.rating = 'positive' AND r.sentiment = 'negative') OR (r.rating = 'negative' AND r.sentiment = 'positive')")} AS mismatched,
              ${count("r.analysed_by = 'person'")} AS corrected
       FROM responses r LEFT JOIN outbox o ON o.response_id = r.id AND o.kind = 'invite' WHERE ${cohort}`,
      args,
    ),
    pool.query<{ theme: string } & Tones>(
      `SELECT theme, ${tones("r.sentiment")} FROM responses r CROSS JOIN LATERAL unnest(r.themes) AS theme WHERE ${cohort}
       GROUP BY theme ORDER BY count(*) DESC, theme`,
      args,
    ),
    // What the customer wrote says more than what they tapped, so the comment's sentiment wins where there is one.
    pool.query<{ day: string } & Tones>(
      `SELECT to_char(r.answered_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS day, ${tones("COALESCE(r.sentiment, r.rating)")}
       FROM responses r WHERE ${cohort} AND r.answered_at IS NOT NULL GROUP BY 1 ORDER BY 1`,
      args,
    ),
    pool.query<{ n: number }>("SELECT count(*)::int AS n FROM customers WHERE api_key_id = $1 AND opted_out_at IS NOT NULL", [owner]),
  ]);
  const t = totals.rows[0]!;
  const ratings = { positive: t.rp, neutral: t.ro, negative: t.rn };
  return {
    days,
    funnel: { invited: t.invited, delivered: t.delivered, read: t.read, answered: t.answered, commented: t.commented },
    score: { metric: survey.metric, value: scoreOf(survey.metric, ratings), ratings },
    sentiment: { positive: t.positive, neutral: t.neutral, negative: t.negative },
    mismatched: t.mismatched,
    corrected: t.corrected,
    themes: themes.rows,
    trend: trend.rows,
    optedOut: out.rows[0]!.n,
  };
}
