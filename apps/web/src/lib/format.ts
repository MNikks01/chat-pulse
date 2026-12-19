const IST: Intl.DateTimeFormatOptions = { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" };

/** Times as the team reads them: Indian time, e.g. "10 Dec, 6:00 pm". */
export const when = (iso: string) => new Date(iso).toLocaleString("en-IN", IST);

/** A report day, already in Indian time: "2026-12-10" becomes "10 Dec". */
export const day = (d: string) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", day: "numeric", month: "short" });

/** "42%" of a whole; a dash when there is nothing to divide by. */
export const percent = (part: number, whole: number) => (whole === 0 ? "—" : `${Math.round((part / whole) * 100)}%`);

export type Metric = "csat" | "nps";
export const scoreText = (metric: Metric, value: number | null) =>
  value === null ? "—" : metric === "csat" ? `${value}%` : value > 0 ? `+${value}` : String(value);
export const ratingText = (metric: Metric, score: number) =>
  metric === "nps" ? `${score}/10` : (["Bad", "Okay", "Good"][score - 1] ?? String(score));

export interface InviteRow {
  phone: string;
  ref: string;
  name?: string;
}
/** Pasted rows of "phone, order, name". Commas or tabs, so a copy from a spreadsheet works. The name can be left out. */
export function parseRows(text: string): { rows: InviteRow[]; error: string | null } {
  const rows: InviteRow[] = [];
  for (const [i, line] of text.split("\n").entries()) {
    if (!line.trim()) continue;
    const [phone = "", ref = "", ...name] = line.split(/[,\t]/).map((c) => c.trim());
    if (!phone || !ref) return { rows: [], error: `Line ${i + 1} needs a phone number and an order, separated by a comma` };
    const who = name.join(" ").trim();
    rows.push(who ? { phone, ref, name: who } : { phone, ref });
  }
  return rows.length ? { rows, error: null } : { rows, error: "Paste at least one customer" };
}
