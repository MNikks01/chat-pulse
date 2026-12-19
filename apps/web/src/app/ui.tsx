import type { ReactNode } from "react";
import type { Tone, Tones } from "@/lib/api";

/** Shared table pieces, so every page's tables look the same. */
export function Table({ head, children, empty }: { head: ReactNode[]; children: ReactNode; empty?: ReactNode }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-zinc-200 dark:border-zinc-800">
      <table className="w-full text-left text-sm">
        <thead className="bg-zinc-50 text-zinc-600 dark:bg-zinc-900 dark:text-zinc-400">
          <tr>
            {head.map((h, i) => (
              <th key={i} className="px-4 py-3 font-medium">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">{empty ?? children}</tbody>
      </table>
    </div>
  );
}

export const Td = ({ children, className = "" }: { children: ReactNode; className?: string }) => (
  <td className={`px-4 py-3 align-top ${className}`}>{children}</td>
);

export function Empty({ cols, children }: { cols: number; children: ReactNode }) {
  return (
    <tr>
      <td colSpan={cols} className="px-4 py-8 text-center text-zinc-600 dark:text-zinc-400">
        {children}
      </td>
    </tr>
  );
}

const tones = {
  good: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300",
  bad: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300",
  neutral: "bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300",
  warn: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-300",
};
export const Badge = ({ tone, children }: { tone: keyof typeof tones; children: ReactNode }) => (
  <span className={`inline-block rounded px-2 py-0.5 text-xs font-medium ${tones[tone]}`}>{children}</span>
);

export const NeedsKey = () => (
  <p className="text-zinc-600">Set WEB_API_KEY to the team&apos;s API key (node dist/keys.js web) and restart the web app.</p>
);

const TONE = { positive: "good", neutral: "neutral", negative: "bad" } as const;
export const ToneBadge = ({ tone }: { tone: Tone }) => <Badge tone={TONE[tone]}>{tone}</Badge>;

export const Stat = ({ title, value, note }: { title: string; value: string | number; note?: string }) => (
  <div className="rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
    <p className="text-sm text-zinc-600 dark:text-zinc-400">{title}</p>
    <p className="text-2xl font-semibold tabular-nums">{value}</p>
    {note ? <p className="text-xs text-zinc-600 dark:text-zinc-400">{note}</p> : null}
  </div>
);

const PARTS = [
  ["positive", "bg-emerald-600"],
  ["neutral", "bg-zinc-400"],
  ["negative", "bg-red-600"],
] as const;
export const Legend = () => (
  <p className="flex gap-4 text-xs text-zinc-600 dark:text-zinc-400">
    {PARTS.map(([name, colour]) => (
      <span key={name} className="flex items-center gap-1.5">
        <span className={`size-2.5 rounded-sm ${colour}`} />
        {name}
      </span>
    ))}
  </p>
);
/** One stacked bar. The numbers are in its label, so it does not depend on colour. */
export function ToneBar({ tones, widest }: { tones: Tones; widest: number }) {
  const text = PARTS.map(([name]) => `${tones[name]} ${name}`).join(", ");
  return (
    <span role="img" aria-label={text} title={text} className="flex h-4 gap-0.5">
      {PARTS.map(([name, colour]) =>
        tones[name] ? <span key={name} className={`rounded-sm ${colour}`} style={{ width: `${(tones[name] / widest) * 100}%` }} /> : null,
      )}
    </span>
  );
}
