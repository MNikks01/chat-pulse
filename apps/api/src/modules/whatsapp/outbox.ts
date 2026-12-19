import type pg from "pg";
import type { Metric } from "../feedback/domain.js";

export type Delivery = "queued" | "sending" | "unconfirmed" | "sent" | "delivered" | "read" | "skipped" | "cancelled" | "failed";

export interface OutMessage {
  id: number;
  owner: number;
  attempts: number;
  to: string;
  body: string;
  /** The brand's WhatsApp Business number; null if it has not set one, so nothing can be sent. */
  phoneNumberId: string | null;
  /** Set for an invitation, which must go out as an approved template. */
  invite: { responseId: number; ref: string; customerName: string | null; template: string; language: string; metric: Metric } | null;
}

/** A status may only move a message forward: WhatsApp can deliver "read" before "delivered". */
const BEFORE: Record<"sent" | "delivered" | "read" | "failed", Delivery[]> = {
  sent: ["queued", "sending", "unconfirmed"],
  delivered: ["queued", "sending", "unconfirmed", "sent", "failed"],
  read: ["queued", "sending", "unconfirmed", "sent", "delivered", "failed"],
  failed: ["queued", "sending", "unconfirmed", "sent"],
};

/** Outbound WhatsApp messages: written with the change they report, sent by the worker. */
export class OutboxRepository {
  constructor(private readonly pool: pg.Pool) {}

  async claim(limit: number, leaseMs: number): Promise<OutMessage[]> {
    const { rows } = await this.pool.query<{
      id: string;
      api_key_id: string;
      attempts: number;
      phone: string;
      customer_name: string | null;
      body: string;
      kind: "invite" | "text";
      wa_phone_number_id: string | null;
      response_id: string | null;
      ref: string | null;
      template_name: string | null;
      template_language: string | null;
      metric: Metric | null;
    }>(
      `WITH due AS (
         SELECT id FROM outbox WHERE status = 'queued' AND run_after <= now() ORDER BY run_after, id LIMIT $1 FOR UPDATE SKIP LOCKED
       ), taken AS (
         UPDATE outbox o SET status = 'sending', attempts = o.attempts + 1, locked_until = now() + make_interval(secs => $2::float8 / 1000)
         FROM due WHERE o.id = due.id
         RETURNING o.*
       )
       SELECT t.id, t.api_key_id, t.attempts, c.phone, c.name AS customer_name, t.body, t.kind, b.wa_phone_number_id,
              t.response_id, r.ref, s.template_name, s.template_language, s.metric
       FROM taken t JOIN customers c ON c.id = t.customer_id
       LEFT JOIN brands b ON b.api_key_id = t.api_key_id
       LEFT JOIN responses r ON r.id = t.response_id LEFT JOIN surveys s ON s.id = r.survey_id
       ORDER BY t.id`,
      [limit, leaseMs],
    );
    return rows.map((r) => ({
      id: Number(r.id),
      owner: Number(r.api_key_id),
      attempts: r.attempts,
      to: r.phone,
      body: r.body,
      phoneNumberId: r.wa_phone_number_id,
      invite:
        r.kind === "invite" && r.response_id && r.ref !== null && r.template_name && r.template_language && r.metric
          ? {
              responseId: Number(r.response_id),
              ref: r.ref,
              customerName: r.customer_name,
              template: r.template_name,
              language: r.template_language,
              metric: r.metric,
            }
          : null,
    }));
  }

  /** Records a send's result. A status webhook can get here first, and then only the id is added. */
  async done(
    id: number,
    status: "sent" | "skipped" | "failed" | "unconfirmed",
    detail: { providerId?: string; error?: string },
  ): Promise<void> {
    await this.pool.query(
      `UPDATE outbox SET provider_id = COALESCE($3, provider_id), locked_until = NULL,
              error = CASE WHEN status = 'sending' THEN $4 ELSE error END,
              status = CASE WHEN status = 'sending' THEN $2 ELSE status END
       WHERE id = $1`,
      [id, status, detail.providerId ?? null, detail.error ?? null],
    );
  }

  async retry(id: number, delayMs: number, error: string): Promise<void> {
    await this.pool.query(
      `UPDATE outbox SET status = 'queued', locked_until = NULL, error = $3, run_after = now() + make_interval(secs => $2::float8 / 1000)
       WHERE id = $1 AND status = 'sending'`,
      [id, delayMs, error],
    );
  }

  /** A worker that died mid-send leaves its message claimed. It may have gone out, so it is not sent again. */
  async settleLost(): Promise<number> {
    const { rowCount } = await this.pool.query(
      `UPDATE outbox SET status = 'unconfirmed', locked_until = NULL, error = 'The worker stopped while sending'
       WHERE status = 'sending' AND locked_until < now()`,
    );
    return rowCount ?? 0;
  }

  /** Applies a status webhook. Returns the customer when the message failed because they opted out. */
  async status(owner: number, id: number, status: keyof typeof BEFORE, error: string | null): Promise<{ customerId: number } | undefined> {
    const { rows } = await this.pool.query<{ customer_id: string }>(
      `UPDATE outbox SET status = $3, error = $4, locked_until = NULL WHERE id = $2 AND api_key_id = $1 AND status = ANY($5)
       RETURNING customer_id`,
      [owner, id, status, error, BEFORE[status]],
    );
    return rows[0] && { customerId: Number(rows[0].customer_id) };
  }

  async backlog(): Promise<number> {
    const { rows } = await this.pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM outbox WHERE status = 'queued' AND run_after <= now()",
    );
    return rows[0]!.n;
  }
}
