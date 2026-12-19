import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

/** Meta's `X-Hub-Signature-256`: "sha256=" + hex HMAC-SHA256 of the raw body with the app secret. Constant-time compare. */
export function verifySignature(rawBody: Buffer | undefined, header: string | undefined, appSecret: string): boolean {
  const m = /^sha256=([0-9a-f]{64})$/i.exec(header ?? "");
  if (!m || !rawBody) return false;
  const expected = createHmac("sha256", appSecret).update(rawBody).digest();
  return timingSafeEqual(expected, Buffer.from(m[1]!, "hex"));
}

const UserId = z.string().min(1).max(200);
const Message = z.object({
  id: z.string().min(1).max(200),
  // Left out when the person uses a WhatsApp username and their number is not available; from_user_id is always there.
  from: z
    .string()
    .regex(/^\d{6,15}$/)
    .optional(),
  from_user_id: UserId.optional(),
  type: z.string(),
  text: z.object({ body: z.string().max(4096) }).optional(),
  button: z.object({ payload: z.string().max(256).optional(), text: z.string().max(256).optional() }).optional(),
});
const StatusUpdate = z.object({
  status: z.string(),
  biz_opaque_callback_data: z.string().max(512).optional(),
  errors: z.array(z.object({ code: z.number(), title: z.string().max(500).optional() })).optional(),
});

/** The parts of a WhatsApp Cloud API webhook we use; other fields are ignored. */
export const WebhookPayload = z.object({
  object: z.string(),
  entry: z
    .array(
      z.object({
        changes: z.array(
          z.object({
            value: z.object({
              metadata: z.object({ phone_number_id: z.string().min(1).max(64) }).optional(),
              messages: z.array(Message).max(1000).optional(),
              statuses: z.array(StatusUpdate).max(1000).optional(),
            }),
          }),
        ),
      }),
    )
    .max(1000),
});

export interface Inbound {
  messageId: string;
  phone: string | null;
  userId: string | null;
  /** Null for a photo, voice note or anything else without text. */
  text: string | null;
  /** The payload of a tapped template button. */
  button: string | null;
}
export interface StatusChange {
  outboxId: number;
  status: "sent" | "delivered" | "read" | "failed";
  code: number | null;
  error: string | null;
}
export interface NumberEvents {
  phoneNumberId: string;
  messages: Inbound[];
  statuses: StatusChange[];
}

const KNOWN = z.enum(["sent", "delivered", "read", "failed"]);
/** Reactions and system notices are not answers, so they get no reply. */
const IGNORED = new Set(["reaction", "system", "unsupported", "ephemeral"]);

/** Flattens a webhook into what happened on each business number. */
export function events(p: z.infer<typeof WebhookPayload>): NumberEvents[] {
  return p.entry.flatMap((e) =>
    e.changes.flatMap(({ value: { metadata, messages = [], statuses = [] } }): NumberEvents[] => {
      if (!metadata) return [];
      return [
        {
          phoneNumberId: metadata.phone_number_id,
          messages: messages
            .filter((m) => !IGNORED.has(m.type) && (m.from !== undefined || m.from_user_id !== undefined))
            .map((m) => ({
              messageId: m.id,
              phone: m.from ?? null,
              userId: m.from_user_id ?? null,
              // Postgres text cannot hold NUL.
              text:
                (m.type === "text" ? m.text?.body : m.type === "button" ? m.button?.text : undefined)?.replaceAll("\0", "").trim() || null,
              button: m.type === "button" ? (m.button?.payload ?? null) : null,
            })),
          statuses: statuses.flatMap((s) => {
            const status = KNOWN.safeParse(s.status);
            const tag = /^cpo:(\d{1,15})$/.exec(s.biz_opaque_callback_data ?? "");
            if (!status.success || !tag) return [];
            const err = s.errors?.[0];
            return [
              {
                outboxId: Number(tag[1]),
                status: status.data,
                code: err?.code ?? null,
                error: err ? `${err.title ?? "Not delivered"} (code ${err.code})` : null,
              },
            ];
          }),
        },
      ];
    }),
  );
}
