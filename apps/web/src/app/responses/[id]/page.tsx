import { notFound } from "next/navigation";
import { apiGet, configured, Id, ResponseSchema } from "@/lib/api";
import { ratingText, when } from "@/lib/format";
import { LabelForm } from "../../forms";
import { NeedsKey, ToneBadge } from "../../ui";

export const dynamic = "force-dynamic";

const BY = { claude: "Labelled by Claude", rules: "Labelled by the word rules", person: "Labelled by a person" };

export default async function ResponsePage({ params }: { params: Promise<{ id: string }> }) {
  if (!configured()) return <NeedsKey />;
  const id = Id.safeParse((await params).id);
  const r = id.success ? await apiGet(`/v1/responses/${id.data}`, ResponseSchema) : null;
  if (!r) notFound();
  return (
    <div className="space-y-6">
      <section className="space-y-1">
        <h1 className="text-3xl font-semibold tracking-tight">{r.customer.name ?? r.customer.phone}</h1>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">
          Order {r.ref}, {r.customer.phone}, {r.survey.name}
        </p>
      </section>
      <div className="grid gap-8 md:grid-cols-2">
        <section aria-label="Conversation" className="space-y-3 rounded-lg bg-zinc-100 p-4 dark:bg-zinc-900">
          {r.conversation.map((m, i) => (
            <div key={i} className={`flex ${m.direction === "in" ? "justify-start" : "justify-end"}`}>
              <div
                className={`max-w-[85%] rounded-lg px-3 py-2 text-sm ${m.direction === "in" ? "bg-white dark:bg-zinc-800" : "bg-emerald-100 dark:bg-emerald-950"}`}
              >
                <p className="whitespace-pre-line">{m.text}</p>
                <p className="mt-1 text-right text-xs text-zinc-600 dark:text-zinc-400">
                  {when(m.at)}
                  {m.status ? `, ${m.status}` : ""}
                </p>
                {m.error ? <p className="text-xs text-red-700 dark:text-red-400">{m.error}</p> : null}
              </div>
            </div>
          ))}
        </section>
        <section className="space-y-4">
          <dl className="grid grid-cols-[6rem_1fr] gap-y-2 text-sm">
            <dt className="text-zinc-600 dark:text-zinc-400">Rating</dt>
            <dd>{r.score === null ? "Not given" : ratingText(r.survey.metric, r.score)}</dd>
            <dt className="text-zinc-600 dark:text-zinc-400">Sentiment</dt>
            <dd>{r.sentiment ? <ToneBadge tone={r.sentiment} /> : r.comment ? "Being labelled" : "No comment yet"}</dd>
            <dt className="text-zinc-600 dark:text-zinc-400">Themes</dt>
            <dd>{r.themes.join(", ") || "None"}</dd>
            {r.gist ? (
              <>
                <dt className="text-zinc-600 dark:text-zinc-400">In short</dt>
                <dd>{r.gist}</dd>
              </>
            ) : null}
          </dl>
          {r.analysedBy ? <p className="text-xs text-zinc-600 dark:text-zinc-400">{BY[r.analysedBy]}</p> : null}
          {r.comment ? <LabelForm id={r.id} sentiment={r.sentiment} themes={r.themes} all={r.surveyThemes} /> : null}
        </section>
      </div>
    </div>
  );
}
