import type { Metadata } from "next";
import Link from "next/link";
import { z } from "zod";
import { apiGet, configured, Id, ResponseListSchema, Tone } from "@/lib/api";
import { button, input } from "@/lib/styles";
import { ResponseTable } from "../components";
import { NeedsKey } from "../ui";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Responses" };

const PAGE = 50;
const Query = z.object({
  survey: Id.optional().catch(undefined),
  sentiment: Tone.optional().catch(undefined),
  theme: z.string().min(1).max(60).optional().catch(undefined),
  mismatch: z.literal("true").optional().catch(undefined),
  page: Id.catch(1),
});

export default async function ResponsesPage({ searchParams }: { searchParams: Promise<Record<string, unknown>> }) {
  if (!configured()) return <NeedsKey />;
  const { page, ...filters } = Query.parse(await searchParams);
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(filters)) if (v !== undefined) q.set(k, String(v));
  const list = await apiGet(`/v1/responses?${q}&limit=${PAGE}&offset=${(page - 1) * PAGE}`, ResponseListSchema);
  const responses = list?.responses ?? [];
  const link = (p: number) => `/responses?${q}&page=${p}`;
  return (
    <div className="space-y-6">
      <h1 className="text-3xl font-semibold tracking-tight">Responses</h1>
      <form className="flex flex-wrap items-center gap-2">
        {filters.survey ? <input type="hidden" name="survey" value={filters.survey} /> : null}
        <select name="sentiment" aria-label="Sentiment" defaultValue={filters.sentiment ?? ""} className={input}>
          <option value="">Any sentiment</option>
          <option value="positive">Positive</option>
          <option value="neutral">Neutral</option>
          <option value="negative">Negative</option>
        </select>
        <input name="theme" aria-label="Theme" placeholder="Theme" defaultValue={filters.theme ?? ""} className={input} />
        <label className="flex items-center gap-1.5 text-sm">
          <input type="checkbox" name="mismatch" value="true" defaultChecked={filters.mismatch !== undefined} />
          Rating and comment disagree
        </label>
        <button className={button}>Filter</button>
      </form>
      <ResponseTable responses={responses} empty="Nothing matches." />
      <nav className="flex gap-4 text-sm">
        {page > 1 ? (
          <Link href={link(page - 1)} className="underline">
            Newer
          </Link>
        ) : null}
        {responses.length === PAGE ? (
          <Link href={link(page + 1)} className="underline">
            Older
          </Link>
        ) : null}
      </nav>
    </div>
  );
}
