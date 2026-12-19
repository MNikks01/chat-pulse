import type { Metadata } from "next";
import Link from "next/link";
import { apiGet, BrandSchema, configured, SurveyListSchema } from "@/lib/api";
import { BrandForm, SurveyForm } from "../forms";
import { Empty, NeedsKey, Table, Td } from "../ui";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Surveys" };

const LANGUAGE = { en: "English", hi: "Hindi", hinglish: "Hinglish" };

export default async function SurveysPage() {
  if (!configured()) return <NeedsKey />;
  const [brand, list] = await Promise.all([apiGet("/v1/brand", BrandSchema), apiGet("/v1/surveys?limit=100", SurveyListSchema)]);
  const surveys = list?.surveys ?? [];
  return (
    <div className="space-y-8">
      <h1 className="text-3xl font-semibold tracking-tight">Surveys</h1>
      <Table head={["Name", "Type", "Language", "Question"]} empty={surveys.length ? undefined : <Empty cols={4}>No surveys yet.</Empty>}>
        {surveys.map((s) => (
          <tr key={s.id}>
            <Td className="whitespace-nowrap">
              <Link href={`/surveys/${s.id}`} className="font-medium underline-offset-2 hover:underline">
                {s.name}
              </Link>
            </Td>
            <Td>{s.metric === "csat" ? "Buttons" : "NPS"}</Td>
            <Td>{LANGUAGE[s.language]}</Td>
            <Td>{s.question}</Td>
          </tr>
        ))}
      </Table>
      <SurveyForm />
      <BrandForm name={brand?.name ?? null} waPhoneNumberId={brand?.waPhoneNumberId ?? null} />
    </div>
  );
}
