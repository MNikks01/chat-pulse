import Link from "next/link";
import type { ResponseSummary } from "@/lib/api";
import { ratingText, when } from "@/lib/format";
import { Badge, Empty, Table, Td, ToneBadge } from "./ui";

/** The answers table used on the dashboard and the responses page. */
export function ResponseTable({ responses, empty }: { responses: ResponseSummary[]; empty: string }) {
  return (
    <Table
      head={["Customer", "Rating", "Comment", "Sentiment", "Themes", "When"]}
      empty={responses.length ? undefined : <Empty cols={6}>{empty}</Empty>}
    >
      {responses.map((r) => (
        <tr key={r.id}>
          <Td className="whitespace-nowrap">
            <Link href={`/responses/${r.id}`} className="font-medium underline-offset-2 hover:underline">
              {r.customer.name ?? r.customer.phone}
            </Link>
            <p className="text-xs text-zinc-600 dark:text-zinc-400">{r.ref}</p>
          </Td>
          <Td className="whitespace-nowrap">{r.score === null ? "—" : ratingText(r.survey.metric, r.score)}</Td>
          <Td className="max-w-md">
            <p className="whitespace-pre-line">{r.comment ?? "—"}</p>
            {r.gist ? <p className="text-xs text-zinc-600 dark:text-zinc-400">{r.gist}</p> : null}
          </Td>
          <Td>{r.sentiment ? <ToneBadge tone={r.sentiment} /> : r.comment ? <Badge tone="warn">labelling</Badge> : "—"}</Td>
          <Td>{r.themes.join(", ") || "—"}</Td>
          <Td className="whitespace-nowrap">{r.answeredAt ? when(r.answeredAt) : (r.delivery ?? "—")}</Td>
        </tr>
      ))}
    </Table>
  );
}
