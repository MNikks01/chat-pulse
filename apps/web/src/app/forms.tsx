"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect, type ReactNode } from "react";
import { box, button, input } from "@/lib/styles";
import { createSurvey, invite, relabel, saveBrand, type FormState } from "./actions";

const initial: FormState = { error: null, done: 0 };
const Field = ({ name, children }: { name: string; children: ReactNode }) => (
  <label className="flex flex-col gap-1 text-sm">
    {name}
    {children}
  </label>
);
function Submit({ pending, state, children }: { pending: boolean; state: FormState; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <button disabled={pending} className={button}>
        {pending ? "Saving…" : children}
      </button>
      <p role="status" className={`text-sm ${state.error ? "text-red-700 dark:text-red-400" : "text-emerald-700 dark:text-emerald-400"}`}>
        {state.error ?? state.message}
      </p>
    </div>
  );
}

/** Reloads the server-rendered page on an interval, so the dashboard stays current. */
export function AutoRefresh({ seconds }: { seconds: number }) {
  const router = useRouter();
  useEffect(() => {
    const t = setInterval(() => router.refresh(), seconds * 1000);
    return () => clearInterval(t);
  }, [router, seconds]);
  return null;
}

export function BrandForm({ name, waPhoneNumberId }: { name: string | null; waPhoneNumberId: string | null }) {
  const [state, action, pending] = useActionState(saveBrand, initial);
  return (
    <form action={action} className={box}>
      <h2 className="text-lg font-semibold">Brand</h2>
      <div className="flex flex-wrap items-end gap-3">
        <Field name="Name">
          <input name="name" required maxLength={100} defaultValue={name ?? ""} className={`${input} w-64`} />
        </Field>
        <Field name="WhatsApp phone number ID (from Meta)">
          <input name="waPhoneNumberId" pattern="\d{5,30}" defaultValue={waPhoneNumberId ?? ""} className={`${input} w-56`} />
        </Field>
      </div>
      <Submit pending={pending} state={state}>
        Save
      </Submit>
    </form>
  );
}

export function SurveyForm() {
  const [state, action, pending] = useActionState(createSurvey, initial);
  return (
    <form action={action} className={box}>
      <h2 className="text-lg font-semibold">New survey</h2>
      <div className="flex flex-wrap items-end gap-3">
        <Field name="Name">
          <input name="name" required maxLength={100} className={`${input} w-56`} />
        </Field>
        <Field name="Question type">
          <select name="metric" className={input}>
            <option value="csat">Good, Okay or Bad buttons</option>
            <option value="nps">0 to 10 (NPS)</option>
          </select>
        </Field>
        <Field name="Language">
          <select name="language" className={input}>
            <option value="en">English</option>
            <option value="hi">Hindi</option>
            <option value="hinglish">Hinglish</option>
          </select>
        </Field>
        <Field name="WhatsApp template name">
          <input name="templateName" required pattern="[a-z0-9_]+" placeholder="order_feedback" className={`${input} w-48`} />
        </Field>
        <Field name="Days before asking again">
          <input name="cooldownDays" type="number" min={0} max={365} defaultValue={30} required className={`${input} w-24`} />
        </Field>
      </div>
      <Field name="Question, with {{1}} for the customer's name and {{2}} for the order (leave empty for the standard one)">
        <textarea name="question" rows={2} maxLength={1024} className={input} />
      </Field>
      <Field name="Themes to look for, comma separated (leave empty for the standard list)">
        <input name="themes" maxLength={800} placeholder="delivery, packaging, taste" className={input} />
      </Field>
      <Submit pending={pending} state={state}>
        Create survey
      </Submit>
    </form>
  );
}

export function InviteForm({ id }: { id: number }) {
  const [state, action, pending] = useActionState(invite, initial);
  return (
    <form action={action} className={box}>
      <h2 className="text-lg font-semibold">Ask customers</h2>
      <input type="hidden" name="id" value={id} />
      <Field name="One customer per line: phone, order, name">
        <textarea name="customers" required rows={5} placeholder={"98765 43210, #1042, Priya"} className={`${input} font-mono`} />
      </Field>
      <Submit pending={pending} state={state}>
        Send on WhatsApp
      </Submit>
    </form>
  );
}

export function LabelForm({ id, sentiment, themes, all }: { id: number; sentiment: string | null; themes: string[]; all: string[] }) {
  const [state, action, pending] = useActionState(relabel, initial);
  return (
    <form action={action} className={box}>
      <h2 className="text-lg font-semibold">Correct the label</h2>
      <input type="hidden" name="id" value={id} />
      <Field name="Sentiment">
        <select name="sentiment" key={sentiment} defaultValue={sentiment ?? "neutral"} className={`${input} w-40`}>
          <option value="positive">Positive</option>
          <option value="neutral">Neutral</option>
          <option value="negative">Negative</option>
        </select>
      </Field>
      <fieldset key={themes.join()} className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
        <legend className="mb-1">Themes</legend>
        {all.map((t) => (
          <label key={t} className="flex items-center gap-1.5">
            <input type="checkbox" name="themes" value={t} defaultChecked={themes.includes(t)} />
            {t}
          </label>
        ))}
      </fieldset>
      <Submit pending={pending} state={state}>
        Save label
      </Submit>
    </form>
  );
}
