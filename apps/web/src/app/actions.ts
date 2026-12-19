"use server";

import { revalidatePath } from "next/cache";
import { apiPost, apiPut, Id, InviteResultSchema } from "@/lib/api";
import { parseRows } from "@/lib/format";

export type FormState = { error: string | null; done: number; message?: string };

const field = (form: FormData, name: string) => {
  const v = form.get(name);
  return typeof v === "string" ? v.trim() : "";
};
const list = (s: string) =>
  s
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);

export async function saveBrand(prev: FormState, form: FormData): Promise<FormState> {
  const res = await apiPut("/v1/brand", { name: field(form, "name"), waPhoneNumberId: field(form, "waPhoneNumberId") || null });
  if (!res.ok) return { ...prev, error: res.error };
  revalidatePath("/surveys");
  return { error: null, done: prev.done + 1, message: "Saved" };
}

export async function createSurvey(prev: FormState, form: FormData): Promise<FormState> {
  const themes = list(field(form, "themes"));
  const res = await apiPost("/v1/surveys", {
    name: field(form, "name"),
    metric: field(form, "metric"),
    language: field(form, "language"),
    templateName: field(form, "templateName"),
    cooldownDays: Number(field(form, "cooldownDays")),
    question: field(form, "question") || undefined,
    themes: themes.length ? themes : undefined,
  });
  if (!res.ok) return { ...prev, error: res.error };
  revalidatePath("/surveys");
  return { error: null, done: prev.done + 1, message: "Survey created" };
}

export async function invite(prev: FormState, form: FormData): Promise<FormState> {
  const id = Id.parse(form.get("id"));
  const { rows, error } = parseRows(field(form, "customers"));
  if (error) return { ...prev, error };
  const res = await apiPost(`/v1/surveys/${id}/invites`, { customers: rows });
  if (!res.ok) return { ...prev, error: res.error };
  const r = InviteResultSchema.parse(res.data);
  const skipped = [
    [r.optedOut, "opted out"],
    [r.alreadyAsked, "already asked about that order"],
    [r.coolingDown, "asked recently"],
    [r.repeated, "repeated in the list"],
    [r.invalidRows.length, `with a phone number we could not read (customer ${r.invalidRows.join(", ")})`],
  ]
    .filter(([n]) => n)
    .map(([n, why]) => `${n} ${why}`);
  revalidatePath("/");
  return { error: null, done: prev.done + 1, message: `${r.invited} invited${skipped.length ? `. Skipped: ${skipped.join(", ")}` : ""}` };
}

export async function relabel(prev: FormState, form: FormData): Promise<FormState> {
  const id = Id.parse(form.get("id"));
  const themes = form.getAll("themes").filter((t) => typeof t === "string");
  const res = await apiPut(`/v1/responses/${id}/label`, { sentiment: field(form, "sentiment"), themes });
  if (!res.ok) return { ...prev, error: res.error };
  revalidatePath(`/responses/${id}`);
  return { error: null, done: prev.done + 1, message: "Saved" };
}
