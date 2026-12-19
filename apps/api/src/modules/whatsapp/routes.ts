import { Router, type RequestHandler } from "express";
import type { Metrics } from "../../lib/metrics.js";
import type { FeedbackRepository } from "../feedback/repository.js";
import type { SurveyRepository } from "../surveys/repository.js";
import { OPTED_OUT } from "./client.js";
import type { OutboxRepository } from "./outbox.js";
import { events, verifySignature, WebhookPayload } from "./webhook.js";

export interface WhatsAppRouteDeps {
  surveys: Pick<SurveyRepository, "ownerOfNumber">;
  feedback: Pick<FeedbackRepository, "receive" | "optOut">;
  outbox: Pick<OutboxRepository, "status">;
  metrics: Metrics;
  /** Unset: the webhook answers 503, so nothing unsigned is ever accepted. */
  appSecret?: string | undefined;
  verifyToken?: string | undefined;
  json: RequestHandler;
  log: { warn(obj: object, msg: string): void };
}

/**
 * The WhatsApp Cloud API webhook. GET is Meta's subscription handshake. POST must carry a valid signature. Handling a
 * message is only database work, so it is done before the 200: if it fails, Meta redelivers, and what was already
 * handled is dropped by message id.
 */
export function whatsappRoutes(d: WhatsAppRouteDeps): Router {
  const router = Router();

  router.get("/webhooks/whatsapp", (req, res) => {
    const { "hub.mode": mode, "hub.verify_token": token, "hub.challenge": challenge } = req.query;
    if (!d.verifyToken) return void res.status(503).json({ error: "WhatsApp is not configured" });
    if (mode !== "subscribe" || token !== d.verifyToken || typeof challenge !== "string" || !/^[\w-]{1,200}$/.test(challenge))
      return void res.status(403).json({ error: "Verification failed" });
    res.type("text/plain").send(challenge);
  });

  router.post("/webhooks/whatsapp", d.json, async (req, res) => {
    if (!d.appSecret) return void res.status(503).json({ error: "WhatsApp is not configured" });
    if (!verifySignature(req.rawBody, req.header("x-hub-signature-256"), d.appSecret))
      return void res.status(401).json({ error: "Invalid signature" });
    const parsed = WebhookPayload.safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ error: "Unrecognised payload" });
    let handled = 0;
    for (const n of events(parsed.data)) {
      if (!n.messages.length && !n.statuses.length) continue;
      const owner = await d.surveys.ownerOfNumber(n.phoneNumberId);
      if (owner === undefined) {
        d.log.warn({ phoneNumberId: n.phoneNumberId }, "WhatsApp event for a number no brand uses");
        continue;
      }
      for (const m of n.messages) {
        const outcome = await d.feedback.receive(owner, m);
        d.metrics.whatsapp.inc({ direction: "in", status: outcome });
        if (outcome !== "duplicate") handled++;
      }
      for (const s of n.statuses) {
        const hit = await d.outbox.status(owner, s.outboxId, s.status, s.error);
        d.metrics.whatsapp.inc({ direction: "out", status: `webhook_${s.status}` });
        if (hit && s.code === OPTED_OUT) await d.feedback.optOut(owner, { customerId: hit.customerId });
      }
    }
    res.json({ handled });
  });

  return router;
}
