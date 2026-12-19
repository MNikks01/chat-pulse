import Link from "next/link";
import { z } from "zod";
import { apiGet, configured, Id, ReportSchema, ResponseListSchema, SurveyListSchema } from "@/lib/api";
import { day, percent, scoreText } from "@/lib/format";
import { button, input } from "@/lib/styles";
import { ResponseTable } from "./components";
import { AutoRefresh } from "./forms";
import { Legend, NeedsKey, Stat, ToneBar } from "./ui";

export const dynamic = "force-dynamic";

const Query = z.object({ survey: Id.optional().catch(undefined), days: z.enum(["7", "30", "90"]).catch("30") });

export default async function DashboardPage({ searchParams }: { searchParams: Promise<Record<string, unknown>> }) {
  if (!configured()) return <NeedsKey />;
  const { survey: wanted, days } = Query.parse(await searchParams);
  const surveys = (await apiGet("/v1/surveys?limit=100", SurveyListSchema))?.surveys ?? [];
  const survey = surveys.find((s) => s.id === wanted) ?? surveys[0];
  if (!survey)
    return (
      <p>
        No surveys yet.{" "}
        <Link href="/surveys" className="underline">
          Create the first one
        </Link>
        .
      </p>
    );
  const [r, latest] = await Promise.all([
    apiGet(`/v1/surveys/${survey.id}/report?days=${days}`, ReportSchema),
    apiGet(`/v1/responses?survey=${survey.id}&commented=true&limit=8`, ResponseListSchema),
  ]);
  if (!r) return null;
  const size = (t: { positive: number; neutral: number; negative: number }) => t.positive + t.neutral + t.negative;
  const { invited, delivered, answered, commented } = r.funnel;
  const busiest = Math.max(1, ...r.trend.map(size));
  const biggest = Math.max(1, ...r.themes.map(size));
  return (
    <div className="space-y-8">
      <AutoRefresh seconds={15} />
      <section className="flex flex-wrap items-end justify-between gap-4">
        <h1 className="text-3xl font-semibold tracking-tight">What customers say</h1>
        <form className="flex items-center gap-2">
          <select name="survey" aria-label="Survey" defaultValue={survey.id} className={input}>
            {surveys.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          <select name="days" aria-label="Period" defaultValue={days} className={input}>
            {["7", "30", "90"].map((d) => (
              <option key={d} value={d}>
                Last {d} days
              </option>
            ))}
          </select>
          <button className={button}>Show</button>
        </form>
      </section>

      <section className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <Stat
          title={survey.metric === "csat" ? "Said good" : "NPS"}
          value={scoreText(survey.metric, r.score.value)}
          note={`${size(r.score.ratings)} ratings`}
        />
        <Stat title="Answered" value={percent(answered, invited)} note={`${answered} of ${invited} asked`} />
        <Stat title="Delivered" value={percent(delivered, invited)} note={`${delivered} of ${invited}`} />
        <Stat title="Wrote a comment" value={percent(commented, answered)} note={`${commented} of ${answered} answers`} />
        <Stat title="Opted out" value={r.optedOut} note="all surveys" />
      </section>

      <div className="grid gap-8 md:grid-cols-2">
        <section className="space-y-3">
          <h2 className="text-xl font-semibold">What they write about</h2>
          <Legend />
          {r.themes.length ? (
            <ul className="space-y-2 text-sm">
              {r.themes.map((t) => (
                <li key={t.theme} className="grid grid-cols-[8rem_1fr_2rem] items-center gap-3">
                  <Link href={`/responses?survey=${survey.id}&theme=${encodeURIComponent(t.theme)}`} className="hover:underline">
                    {t.theme}
                  </Link>
                  <ToneBar tones={t} widest={biggest} />
                  <span className="text-right tabular-nums">{size(t)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-zinc-600 dark:text-zinc-400">No comments with a theme yet.</p>
          )}
        </section>
        <section className="space-y-3">
          <h2 className="text-xl font-semibold">Answers by day</h2>
          <Legend />
          {r.trend.length ? (
            <ul className="space-y-2 text-sm">
              {r.trend.slice(-14).map((t) => (
                <li key={t.day} className="grid grid-cols-[4rem_1fr_2rem] items-center gap-3">
                  <span>{day(t.day)}</span>
                  <ToneBar tones={t} widest={busiest} />
                  <span className="text-right tabular-nums">{size(t)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-zinc-600 dark:text-zinc-400">No answers yet.</p>
          )}
        </section>
      </div>

      {r.mismatched ? (
        <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200">
          {r.mismatched} {r.mismatched === 1 ? "customer" : "customers"} rated one way and wrote the other.{" "}
          <Link href={`/responses?survey=${survey.id}&mismatch=true`} className="underline">
            Read them
          </Link>
        </p>
      ) : null}

      <section className="space-y-3">
        <h2 className="text-xl font-semibold">Latest comments</h2>
        <ResponseTable responses={latest?.responses ?? []} empty="No comments yet." />
      </section>
    </div>
  );
}
