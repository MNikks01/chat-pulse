import { z } from "zod";

/**
 * A failed send. retry: Meta did not take the message. unconfirmed: the request may have arrived, so sending again
 * could message the customer twice. opted_out: the customer stopped messages from this business in WhatsApp.
 */
export type Failure = "retry" | "unconfirmed" | "opted_out" | "permanent";
export class SendError extends Error {
  constructor(
    message: string,
    readonly failure: Failure,
  ) {
    super(message);
  }
}

export interface Template {
  name: string;
  language: string;
  /** {{1}} and {{2}} in the body. */
  params: string[];
  /** Payloads for the quick-reply buttons, in template order. */
  payloads: string[];
}
export interface Outgoing {
  to: string;
  /** Echoed back by Meta in every status webhook, so a status finds its message even if our send timed out. */
  tag: string;
  content: { text: string } | { template: Template };
}

export interface WhatsApp {
  readonly enabled: boolean;
  send(phoneNumberId: string, m: Outgoing): Promise<string>;
}

const Sent = z.object({ messages: z.array(z.object({ id: z.string() })).min(1) });
const Failed = z.object({ error: z.object({ code: z.number() }) });

/** Meta's codes (support/error-codes): throughput, pair and spam rate limits, and temporary faults. */
const RETRY = new Set([4, 80007, 130429, 131048, 131056, 131000, 131016, 133004]);
export const OPTED_OUT = 131050;
/** fetch failures where no connection was made, so the message cannot have been sent. */
const NOT_CONNECTED = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "UND_ERR_CONNECT_TIMEOUT"]);
const Cause = z.object({ cause: z.object({ code: z.string() }) });

export function payload({ to, tag, content }: Outgoing) {
  const base = { messaging_product: "whatsapp", recipient_type: "individual", to, biz_opaque_callback_data: tag };
  if ("text" in content) return { ...base, type: "text", text: { body: content.text, preview_url: false } };
  const { name, language, params, payloads } = content.template;
  return {
    ...base,
    type: "template",
    template: {
      name,
      language: { code: language },
      components: [
        { type: "body", parameters: params.map((text) => ({ type: "text", text })) },
        ...payloads.map((p, i) => ({
          type: "button",
          sub_type: "quick_reply",
          index: String(i),
          parameters: [{ type: "payload", payload: p }],
        })),
      ],
    },
  };
}

/** WhatsApp Cloud API messages. Redirects are not followed; every call has a timeout. */
export class CloudWhatsApp implements WhatsApp {
  readonly enabled = true;

  constructor(
    private readonly token: string,
    private readonly opts: { apiVersion: string; timeoutMs: number; baseUrl?: string | undefined; fetch?: typeof fetch },
  ) {}

  async send(phoneNumberId: string, m: Outgoing): Promise<string> {
    const url = `${this.opts.baseUrl ?? "https://graph.facebook.com"}/${this.opts.apiVersion}/${encodeURIComponent(phoneNumberId)}/messages`;
    let res: Response;
    try {
      res = await (this.opts.fetch ?? fetch)(url, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(this.opts.timeoutMs),
        headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json" },
        body: JSON.stringify(payload(m)),
      });
    } catch (err) {
      const cause = Cause.safeParse(err);
      if (cause.success && NOT_CONNECTED.has(cause.data.cause.code)) throw new SendError("could not connect to WhatsApp", "retry");
      throw new SendError("WhatsApp did not answer in time; the message may have been sent", "unconfirmed");
    }
    const body: unknown = await res.json().catch(() => null);
    if (!res.ok) {
      const code = Failed.safeParse(body).data?.error.code;
      const what = `WhatsApp returned ${res.status}${code === undefined ? "" : ` (code ${code})`}`;
      if (code === OPTED_OUT) throw new SendError(what, "opted_out");
      // A 5xx without one of Meta's own codes may come after the message was accepted.
      if (res.status === 429 || (code !== undefined && RETRY.has(code))) throw new SendError(what, "retry");
      throw new SendError(what, res.status >= 500 ? "unconfirmed" : "permanent");
    }
    const parsed = Sent.safeParse(body);
    if (!parsed.success) throw new SendError("WhatsApp's answer had no message id", "unconfirmed");
    return parsed.data.messages[0]!.id;
  }
}

/** Without a token nothing is sent: messages are recorded as skipped, so the flow still works end to end. */
export const noWhatsApp: WhatsApp = {
  enabled: false,
  send: () => Promise.reject(new SendError("WHATSAPP_TOKEN is not set", "permanent")),
};
