import type pg from "pg";
import { transaction } from "../../lib/tx.js";
import type { Delivery } from "../whatsapp/outbox.js";
import type { Inbound } from "../whatsapp/webhook.js";
import { answer, isStop, parseButton, type Language, type Metric, type State, type Tone } from "./domain.js";
import type { ResponseQuery } from "./schemas.js";

export type AnalysedBy = "claude" | "rules" | "person";

export interface ResponseSummary {
  id: number;
  survey: { id: number; name: string; metric: Metric };
  customer: { name: string | null; phone: string };
  ref: string;
  state: State;
  score: number | null;
  rating: Tone | null;
  comment: string | null;
  sentiment: Tone | null;
  themes: string[];
  gist: string | null;
  analysedBy: AnalysedBy | null;
  delivery: Delivery | null;
  invitedAt: string;
  answeredAt: string | null;
}
export interface ResponseDetail extends ResponseSummary {
  surveyThemes: string[];
  /** The WhatsApp conversation, both directions, oldest first. */
  conversation: { direction: "in" | "out"; text: string; status: Delivery | null; error: string | null; at: string }[];
}

interface SummaryRow {
  id: string;
  survey_id: string;
  survey_name: string;
  metric: Metric;
  customer_name: string | null;
  phone: string;
  ref: string;
  state: State;
  score: number | null;
  rating: Tone | null;
  comment: string | null;
  sentiment: Tone | null;
  themes: string[];
  gist: string | null;
  analysed_by: AnalysedBy | null;
  delivery: Delivery | null;
  invited_at: Date;
  answered_at: Date | null;
}
const SUMMARY = `r.id, r.survey_id, s.name AS survey_name, s.metric, c.name AS customer_name, c.phone, r.ref, r.state, r.score, r.rating,
  r.comment, r.sentiment, r.themes, r.gist, r.analysed_by, o.status AS delivery, r.invited_at, r.answered_at`;
const FROM = `FROM responses r JOIN surveys s ON s.id = r.survey_id JOIN customers c ON c.id = r.customer_id
  LEFT JOIN outbox o ON o.response_id = r.id AND o.kind = 'invite'`;

/** The console shows enough to recognise a number, not to copy it. The order reference finds the customer. */
export const maskPhone = (p: string) => `+${p.slice(0, 2)} ${"•".repeat(Math.max(0, p.length - 5))}${p.slice(-3)}`;

const toSummary = (r: SummaryRow): ResponseSummary => ({
  id: Number(r.id),
  survey: { id: Number(r.survey_id), name: r.survey_name, metric: r.metric },
  customer: { name: r.customer_name, phone: maskPhone(r.phone) },
  ref: r.ref,
  state: r.state,
  score: r.score,
  rating: r.rating,
  comment: r.comment,
  sentiment: r.sentiment,
  themes: r.themes,
  gist: r.gist,
  analysedBy: r.analysed_by,
  delivery: r.delivery,
  invitedAt: r.invited_at.toISOString(),
  answeredAt: r.answered_at?.toISOString() ?? null,
});

export interface PendingAnalysis {
  id: number;
  rev: number;
  attempts: number;
  comment: string;
  themes: string[];
}

/** answered: stored against a survey. stopped: an opt-out. unmatched: no open survey, so the text is not kept. */
export type Received = "answered" | "stopped" | "unmatched" | "duplicate";

const STOPPED: Record<Language, string> = {
  en: "Done. You won't get feedback messages from us again.",
  hi: "ठीक है। अब आपको हमारी ओर से फ़ीडबैक मैसेज नहीं आएँगे।",
  hinglish: "Done. Ab aapko humari taraf se feedback messages nahi aayenge.",
};
/** A plain message belongs to the latest survey sent in this time; more text is added to a comment for a day. */
const OPEN_DAYS = 7;
const ADD_HOURS = 24;

export class FeedbackRepository {
  constructor(
    private readonly pool: pg.Pool,
    /** People split a thought over several messages, so labelling waits for a short quiet spell. */
    private readonly analyseDelayMs = 20_000,
  ) {}

  /** Takes one customer message: stores it, moves the survey on and queues the reply, all or nothing. */
  async receive(owner: number, m: Inbound): Promise<Received> {
    const tap = m.button ? parseButton(m.button) : undefined;
    const stop = m.text !== null && isStop(m.text);
    return transaction(this.pool, async (db) => {
      const fresh = await db.query<{ id: string }>(
        "INSERT INTO inbound (api_key_id, wa_message_id) VALUES ($1, $2) ON CONFLICT (api_key_id, wa_message_id) DO NOTHING RETURNING id",
        [owner, m.messageId],
      );
      const inboundId = fresh.rows[0]?.id;
      if (!inboundId) return "duplicate";

      const customer = await this.findCustomer(db, owner, m, tap?.responseId, stop);
      if (!customer) return "unmatched";

      const { rows } = await db.query<{
        id: string;
        state: State;
        rating: Tone | null;
        comment: string | null;
        metric: Metric;
        language: Language;
        ask_happy: string;
        ask_unhappy: string;
        thanks: string;
        analysed_by: AnalysedBy | null;
      }>(
        `SELECT r.id, r.state, r.rating, r.comment, r.analysed_by, s.metric, s.language, s.ask_happy, s.ask_unhappy, s.thanks
         FROM responses r JOIN surveys s ON s.id = r.survey_id
         WHERE r.customer_id = $1 AND CASE WHEN $2::bigint IS NOT NULL THEN r.id = $2 ELSE
           r.invited_at BETWEEN now() - make_interval(days => $3) AND now()
           AND (r.state <> 'commented' OR r.answered_at > now() - make_interval(hours => $4)) END
         ORDER BY r.invited_at DESC, r.id DESC LIMIT 1`,
        [customer.id, tap?.responseId ?? null, OPEN_DAYS, ADD_HOURS],
      );
      const open = rows[0];

      if (stop) {
        if (!customer.optedOut) {
          await this.stopCustomer(db, customer.id);
          await this.queueText(db, owner, customer.id, null, STOPPED[open?.language ?? "en"]);
        }
        return "stopped";
      }
      if (!open) return "unmatched";

      const { change, reply } = answer(
        {
          state: open.state,
          rating: open.rating,
          comment: open.comment,
          metric: open.metric,
          language: open.language,
          askHappy: open.ask_happy,
          askUnhappy: open.ask_unhappy,
          thanks: open.thanks,
        },
        { text: m.text, score: tap?.score },
      );
      await db.query("UPDATE inbound SET response_id = $2, text = $3 WHERE id = $1", [inboundId, open.id, m.text ?? "(not text)"]);
      // A person's label stands: adding to the comment does not put it back in the queue.
      const label = change.comment !== undefined && open.analysed_by !== "person";
      if (Object.keys(change).length)
        await db.query(
          `UPDATE responses SET state = COALESCE($2, state), score = COALESCE($3, score), rating = COALESCE($4, rating),
                  comment = COALESCE($5, comment), comment_rev = comment_rev + ($5::text IS NOT NULL)::int, answered_at = now(),
                  analyse_after = CASE WHEN $6 THEN now() + make_interval(secs => $7::float8 / 1000) ELSE analyse_after END,
                  analyse_attempts = CASE WHEN $6 THEN 0 ELSE analyse_attempts END
           WHERE id = $1`,
          [open.id, change.state ?? null, change.score ?? null, change.rating ?? null, change.comment ?? null, label, this.analyseDelayMs],
        );
      if (reply && !customer.optedOut) await this.queueText(db, owner, customer.id, open.id, reply);
      return "answered";
    });
  }

  /** Finds and locks the customer by number, then by WhatsApp user id, then by the survey their button belongs to. */
  private async findCustomer(
    db: pg.PoolClient,
    owner: number,
    m: Inbound,
    responseId: number | undefined,
    create: boolean,
  ): Promise<{ id: string; optedOut: boolean } | undefined> {
    // Someone we never wrote to can still say STOP, and that must hold if the brand adds them later.
    if (create && m.phone)
      await db.query("INSERT INTO customers (api_key_id, phone) VALUES ($1, $2) ON CONFLICT (api_key_id, phone) DO NOTHING", [
        owner,
        m.phone,
      ]);
    const { rows } = await db.query<{ id: string; opted_out_at: Date | null; wa_user_id: string | null }>(
      `SELECT c.id, c.opted_out_at, c.wa_user_id FROM customers c
       WHERE c.api_key_id = $1 AND (c.phone = $2 OR c.wa_user_id = $3 OR c.id = (SELECT customer_id FROM responses WHERE id = $4 AND api_key_id = $1))
       ORDER BY (c.phone = $2) DESC NULLS LAST, (c.wa_user_id = $3) DESC NULLS LAST LIMIT 1 FOR UPDATE`,
      [owner, m.phone, m.userId, responseId ?? null],
    );
    const c = rows[0];
    if (!c) return undefined;
    if (m.userId && c.wa_user_id !== m.userId) {
      await db.query("UPDATE customers SET wa_user_id = NULL WHERE api_key_id = $1 AND wa_user_id = $2", [owner, m.userId]);
      await db.query("UPDATE customers SET wa_user_id = $2 WHERE id = $1", [c.id, m.userId]);
    }
    return { id: c.id, optedOut: c.opted_out_at !== null };
  }

  private queueText(db: pg.PoolClient, owner: number, customerId: string, responseId: string | null, body: string) {
    return db.query("INSERT INTO outbox (api_key_id, customer_id, response_id, kind, body) VALUES ($1, $2, $3, 'text', $4)", [
      owner,
      customerId,
      responseId,
      body,
    ]);
  }

  private async stopCustomer(db: pg.PoolClient, customerId: string | number) {
    await db.query("UPDATE customers SET opted_out_at = COALESCE(opted_out_at, now()) WHERE id = $1", [customerId]);
    await db.query(
      "UPDATE outbox SET status = 'cancelled', error = 'The customer opted out' WHERE customer_id = $1 AND status = 'queued'",
      [customerId],
    );
  }

  /** Records an opt-out WhatsApp told us about, and cancels what is still queued for them. */
  async optOut(owner: number, who: { customerId: number } | { phone: string }): Promise<void> {
    await transaction(this.pool, async (db) => {
      const { rows } = await db.query<{ id: string }>(
        "SELECT id FROM customers WHERE api_key_id = $1 AND (id = $2 OR phone = $3) FOR UPDATE",
        [owner, "customerId" in who ? who.customerId : null, "phone" in who ? who.phone : null],
      );
      if (rows[0]) await this.stopCustomer(db, rows[0].id);
    });
  }

  async claimAnalysis(limit: number, leaseMs: number): Promise<PendingAnalysis[]> {
    const { rows } = await this.pool.query<{
      id: string;
      comment_rev: number;
      analyse_attempts: number;
      comment: string;
      themes: string[];
    }>(
      `WITH due AS (
         SELECT id FROM responses WHERE analyse_after <= now() ORDER BY analyse_after LIMIT $1 FOR UPDATE SKIP LOCKED
       )
       UPDATE responses r SET analyse_after = now() + make_interval(secs => $2::float8 / 1000), analyse_attempts = r.analyse_attempts + 1
       FROM due, surveys s WHERE r.id = due.id AND s.id = r.survey_id
       RETURNING r.id, r.comment_rev, r.analyse_attempts, r.comment, s.themes`,
      [limit, leaseMs],
    );
    return rows.map((r) => ({ id: Number(r.id), rev: r.comment_rev, attempts: r.analyse_attempts, comment: r.comment, themes: r.themes }));
  }

  /** False if the customer added to the comment meanwhile, or a person labelled it: that result stands. */
  async analysed(
    p: PendingAnalysis,
    a: { sentiment: Tone; themes: string[]; gist: string | null; by: "claude" | "rules" },
  ): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `UPDATE responses SET sentiment = $3, themes = $4, gist = $5, analysed_by = $6, analyse_after = NULL
       WHERE id = $1 AND comment_rev = $2 AND analysed_by IS DISTINCT FROM 'person'`,
      [p.id, p.rev, a.sentiment, a.themes, a.gist, a.by],
    );
    return rowCount === 1;
  }

  async retryAnalysis(p: PendingAnalysis, delayMs: number): Promise<void> {
    await this.pool.query(
      "UPDATE responses SET analyse_after = now() + make_interval(secs => $3::float8 / 1000) WHERE id = $1 AND comment_rev = $2 AND analyse_after IS NOT NULL",
      [p.id, p.rev, delayMs],
    );
  }

  async analysisBacklog(): Promise<number> {
    const { rows } = await this.pool.query<{ n: number }>("SELECT count(*)::int AS n FROM responses WHERE analyse_after <= now()");
    return rows[0]!.n;
  }

  /** A person corrects a label. It is final: the model does not overwrite it. */
  async relabel(
    owner: number,
    id: number,
    label: { sentiment: Tone; themes: string[] },
  ): Promise<"ok" | "not_found" | "no_comment" | "bad_theme"> {
    return transaction(this.pool, async (db) => {
      const { rows } = await db.query<{ comment: string | null; themes: string[] }>(
        "SELECT r.comment, s.themes FROM responses r JOIN surveys s ON s.id = r.survey_id WHERE r.id = $1 AND r.api_key_id = $2 FOR UPDATE OF r",
        [id, owner],
      );
      const r = rows[0];
      if (!r) return "not_found";
      if (r.comment === null) return "no_comment";
      if (!label.themes.every((t) => r.themes.includes(t))) return "bad_theme";
      await db.query("UPDATE responses SET sentiment = $2, themes = $3, analysed_by = 'person', analyse_after = NULL WHERE id = $1", [
        id,
        label.sentiment,
        label.themes,
      ]);
      return "ok";
    });
  }

  async list(owner: number, q: ResponseQuery): Promise<ResponseSummary[]> {
    const { rows } = await this.pool.query<SummaryRow>(
      `SELECT ${SUMMARY} ${FROM}
       WHERE r.api_key_id = $1 AND ($2::bigint IS NULL OR r.survey_id = $2) AND ($3::text IS NULL OR r.sentiment = $3)
         AND ($4::text IS NULL OR $4 = ANY(r.themes)) AND (NOT $5 OR r.comment IS NOT NULL)
         AND (NOT $6 OR (r.rating = 'positive' AND r.sentiment = 'negative') OR (r.rating = 'negative' AND r.sentiment = 'positive'))
       ORDER BY r.id DESC LIMIT $7 OFFSET $8`,
      [owner, q.survey ?? null, q.sentiment ?? null, q.theme ?? null, q.commented, q.mismatch, q.limit, q.offset],
    );
    return rows.map(toSummary);
  }

  async get(owner: number, id: number): Promise<ResponseDetail | undefined> {
    const { rows } = await this.pool.query<SummaryRow & { survey_themes: string[] }>(
      `SELECT ${SUMMARY}, s.themes AS survey_themes ${FROM} WHERE r.api_key_id = $1 AND r.id = $2`,
      [owner, id],
    );
    if (!rows[0]) return undefined;
    const talk = await this.pool.query<{ direction: "in" | "out"; text: string; status: Delivery | null; error: string | null; at: Date }>(
      `SELECT 'out' AS direction, body AS text, status, error, GREATEST(created_at, $2) AS at, id FROM outbox WHERE response_id = $1
       UNION ALL SELECT 'in', text, NULL, NULL, received_at, id FROM inbound WHERE response_id = $1
       ORDER BY at, direction, id LIMIT 200`,
      [id, rows[0].invited_at],
    );
    return {
      ...toSummary(rows[0]),
      surveyThemes: rows[0].survey_themes,
      conversation: talk.rows.map((t) => ({
        direction: t.direction,
        text: t.text,
        status: t.status,
        error: t.error,
        at: t.at.toISOString(),
      })),
    };
  }
}
