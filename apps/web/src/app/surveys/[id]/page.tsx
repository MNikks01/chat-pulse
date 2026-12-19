import { notFound } from "next/navigation";
import { apiGet, configured, Id, SurveySchema } from "@/lib/api";
import { InviteForm } from "../../forms";
import { NeedsKey } from "../../ui";

export const dynamic = "force-dynamic";

export default async function SurveyPage({ params }: { params: Promise<{ id: string }> }) {
  if (!configured()) return <NeedsKey />;
  const id = Id.safeParse((await params).id);
  const s = id.success ? await apiGet(`/v1/surveys/${id.data}`, SurveySchema) : null;
  if (!s) notFound();
  const messages = [
    ["First message", s.question],
    ["After a good rating", s.askHappy],
    ["After any other rating", s.askUnhappy],
    ["After the comment", s.thanks],
  ];
  return (
    <div className="space-y-6">
      <h1 className="text-3xl font-semibold tracking-tight">{s.name}</h1>
      <InviteForm id={s.id} />
      <dl className="space-y-3 text-sm">
        {messages.map(([name, text]) => (
          <div key={name}>
            <dt className="text-zinc-600 dark:text-zinc-400">{name}</dt>
            <dd>{text}</dd>
          </div>
        ))}
        <div>
          <dt className="text-zinc-600 dark:text-zinc-400">Themes</dt>
          <dd>{s.themes.join(", ")}</dd>
        </div>
      </dl>
      <details className="text-sm">
        <summary className="cursor-pointer">Template to submit to Meta</summary>
        <pre className="mt-2 overflow-x-auto rounded-lg bg-zinc-100 p-4 text-xs dark:bg-zinc-900">
          {JSON.stringify(s.template, null, 2)}
        </pre>
      </details>
    </div>
  );
}
