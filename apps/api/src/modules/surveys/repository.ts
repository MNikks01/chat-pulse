import type pg from "pg";
import { transaction } from "../../lib/tx.js";
import type { Language, Metric } from "../feedback/domain.js";
import type { SurveyIn } from "./schemas.js";

export interface Survey extends SurveyIn {
  id: number;
  createdAt: string;
}
interface SurveyRow {
  id: string;
  name: string;
  metric: Metric;
  language: Language;
  template_name: string;
  template_language: string;
  question: string;
  ask_happy: string;
  ask_unhappy: string;
  thanks: string;
  themes: string[];
  cooldown_days: number;
  created_at: Date;
}
const toSurvey = (r: SurveyRow): Survey => ({
  id: Number(r.id),
  name: r.name,
  metric: r.metric,
  language: r.language,
  templateName: r.template_name,
  templateLanguage: r.template_language,
  question: r.question,
  askHappy: r.ask_happy,
  askUnhappy: r.ask_unhappy,
  thanks: r.thanks,
  themes: r.themes,
  cooldownDays: r.cooldown_days,
  createdAt: r.created_at.toISOString(),
});
const COLUMNS =
  "id, name, metric, language, template_name, template_language, question, ask_happy, ask_unhappy, thanks, themes, cooldown_days, created_at";

export interface Invitee {
  phone: string;
  name: string | null;
  ref: string;
}
/** Why each customer in a batch was or was not asked. */
export interface InviteResult {
  invited: number;
  optedOut: number;
  alreadyAsked: number;
  coolingDown: number;
}

export class SurveyRepository {
  constructor(private readonly pool: pg.Pool) {}

  async brand(owner: number): Promise<{ name: string; waPhoneNumberId: string | null } | undefined> {
    const { rows } = await this.pool.query<{ name: string; wa_phone_number_id: string | null }>(
      "SELECT name, wa_phone_number_id FROM brands WHERE api_key_id = $1",
      [owner],
    );
    return rows[0] && { name: rows[0].name, waPhoneNumberId: rows[0].wa_phone_number_id };
  }

  /** Throws a unique violation if another brand already uses the WhatsApp number. */
  async putBrand(owner: number, b: { name: string; waPhoneNumberId: string | null }): Promise<void> {
    await this.pool.query(
      `INSERT INTO brands (api_key_id, name, wa_phone_number_id) VALUES ($1, $2, $3)
       ON CONFLICT (api_key_id) DO UPDATE SET name = EXCLUDED.name, wa_phone_number_id = EXCLUDED.wa_phone_number_id, updated_at = now()`,
      [owner, b.name, b.waPhoneNumberId],
    );
  }

  async ownerOfNumber(phoneNumberId: string): Promise<number | undefined> {
    const { rows } = await this.pool.query<{ api_key_id: string }>("SELECT api_key_id FROM brands WHERE wa_phone_number_id = $1", [
      phoneNumberId,
    ]);
    return rows[0] && Number(rows[0].api_key_id);
  }

  /** Throws a unique violation if the brand already has a survey with that name. */
  async create(owner: number, s: SurveyIn): Promise<Survey> {
    const { rows } = await this.pool.query<SurveyRow>(
      `INSERT INTO surveys (api_key_id, name, metric, language, template_name, template_language, question, ask_happy, ask_unhappy, thanks, themes, cooldown_days)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING ${COLUMNS}`,
      [
        owner,
        s.name,
        s.metric,
        s.language,
        s.templateName,
        s.templateLanguage,
        s.question,
        s.askHappy,
        s.askUnhappy,
        s.thanks,
        s.themes,
        s.cooldownDays,
      ],
    );
    return toSurvey(rows[0]!);
  }

  async list(owner: number, page: { limit: number; offset: number }): Promise<Survey[]> {
    const { rows } = await this.pool.query<SurveyRow>(
      `SELECT ${COLUMNS} FROM surveys WHERE api_key_id = $1 ORDER BY id DESC LIMIT $2 OFFSET $3`,
      [owner, page.limit, page.offset],
    );
    return rows.map(toSurvey);
  }

  async get(owner: number, id: number): Promise<Survey | undefined> {
    const { rows } = await this.pool.query<SurveyRow>(`SELECT ${COLUMNS} FROM surveys WHERE api_key_id = $1 AND id = $2`, [owner, id]);
    return rows[0] && toSurvey(rows[0]);
  }

  /**
   * Queues an invitation for each customer who may be asked: not opted out, not asked about this order by this survey,
   * and not asked by any of the brand's surveys within the cooldown. The upsert locks the customers (in phone order,
   * so two batches cannot deadlock), which makes the checks safe against a concurrent batch. Phones must be unique.
   * Send times use the database clock: an API host running a little ahead would otherwise queue "now" in the future.
   */
  async invite(owner: number, s: Survey, people: Invitee[], sendAt: string | null): Promise<InviteResult> {
    const sorted = [...people].sort((a, b) => (a.phone < b.phone ? -1 : 1));
    return transaction(this.pool, async (db) => {
      const args = [sorted.map((p) => p.phone), sorted.map((p) => p.name), sorted.map((p) => p.ref)];
      await db.query(
        `INSERT INTO customers (api_key_id, phone, name)
         SELECT $1, p.phone, p.name FROM unnest($2::text[], $3::text[]) WITH ORDINALITY AS p(phone, name, n) ORDER BY p.n
         ON CONFLICT (api_key_id, phone) DO UPDATE SET name = COALESCE(EXCLUDED.name, customers.name)`,
        [owner, args[0], args[1]],
      );
      const { rows } = await db.query<{ id: string; name: string | null; ref: string; verdict: keyof InviteResult }>(
        `SELECT c.id, c.name, p.ref,
                CASE WHEN c.opted_out_at IS NOT NULL THEN 'optedOut'
                     WHEN EXISTS (SELECT 1 FROM responses r WHERE r.survey_id = $3 AND r.customer_id = c.id AND r.ref = p.ref) THEN 'alreadyAsked'
                     WHEN c.last_invited_at > now() - make_interval(days => $5) THEN 'coolingDown'
                     ELSE 'invited' END AS verdict
         FROM unnest($2::text[], $4::text[]) AS p(phone, ref) JOIN customers c ON c.api_key_id = $1 AND c.phone = p.phone`,
        [owner, args[0], s.id, args[2], s.cooldownDays],
      );
      const result: InviteResult = { invited: 0, optedOut: 0, alreadyAsked: 0, coolingDown: 0 };
      for (const r of rows) result[r.verdict]++;
      const go = rows.filter((r) => r.verdict === "invited");
      if (!go.length) return result;
      const bodies = go.map((r) => s.question.replaceAll("{{1}}", r.name ?? "there").replaceAll("{{2}}", r.ref));
      await db.query(
        `WITH due AS (SELECT GREATEST(now(), $6::timestamptz) AS at
         ), new AS (
           INSERT INTO responses (api_key_id, survey_id, customer_id, ref, invited_at)
           SELECT $1, $2, g.customer_id, g.ref, due.at FROM due, unnest($3::bigint[], $4::text[]) AS g(customer_id, ref)
           RETURNING id, customer_id
         ), asked AS (
           UPDATE customers SET last_invited_at = due.at FROM due WHERE id = ANY($3::bigint[])
         )
         INSERT INTO outbox (api_key_id, customer_id, response_id, kind, body, run_after)
         SELECT $1, new.customer_id, new.id, 'invite', b.body, due.at
         FROM due CROSS JOIN new JOIN unnest($3::bigint[], $5::text[]) AS b(customer_id, body) USING (customer_id)`,
        [owner, s.id, go.map((r) => r.id), go.map((r) => r.ref), bodies, sendAt],
      );
      return result;
    });
  }
}
