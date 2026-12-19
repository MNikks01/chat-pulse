import { Router, type RequestHandler } from "express";
import { IdParams, isUniqueViolation, PageQuery } from "../../lib/params.js";
import type { Invitee, SurveyRepository } from "./repository.js";
import { BrandIn, InvitesIn, metaTemplate, normalisePhone, SurveyIn } from "./schemas.js";

export interface SurveyRouteDeps {
  repo: SurveyRepository;
  authenticate: RequestHandler;
  idempotency: RequestHandler;
  /** Inviting costs money and reaches people, so it has its own per-key limit. */
  inviteLimit: RequestHandler;
}

export function surveyRoutes({ repo, authenticate, idempotency, inviteLimit }: SurveyRouteDeps): Router {
  const router = Router();
  const owner = (res: { locals: { apiKeyId?: number } }) => res.locals.apiKeyId!;

  router.get("/v1/brand", authenticate, async (_req, res) => {
    res.json((await repo.brand(owner(res))) ?? { name: null, waPhoneNumberId: null });
  });
  router.put("/v1/brand", authenticate, async (req, res) => {
    const b = BrandIn.parse(req.body);
    try {
      await repo.putBrand(owner(res), b);
    } catch (err) {
      if (isUniqueViolation(err)) return void res.status(409).json({ error: "Another brand uses that WhatsApp number" });
      throw err;
    }
    res.json(b);
  });

  router.get("/v1/surveys", authenticate, async (req, res) => {
    const page = PageQuery.parse(req.query);
    res.json({ ...page, surveys: await repo.list(owner(res), page) });
  });
  router.post("/v1/surveys", authenticate, idempotency, async (req, res) => {
    const s = SurveyIn.parse(req.body);
    try {
      res.status(201).json(await repo.create(owner(res), s));
    } catch (err) {
      if (isUniqueViolation(err)) return void res.status(409).json({ error: `A survey named ${s.name} already exists` });
      throw err;
    }
  });
  router.get("/v1/surveys/:id", authenticate, async (req, res) => {
    const s = await repo.get(owner(res), IdParams.parse(req.params).id);
    if (!s) return void res.status(404).json({ error: "Not found" });
    res.json({ ...s, template: metaTemplate(s) });
  });

  router.post("/v1/surveys/:id/invites", authenticate, inviteLimit, idempotency, async (req, res) => {
    const s = await repo.get(owner(res), IdParams.parse(req.params).id);
    if (!s) return void res.status(404).json({ error: "Not found" });
    const body = InvitesIn.parse(req.body);
    // One bad row does not sink the batch: it is counted and its position returned.
    const people = new Map<string, Invitee>();
    const invalidRows: number[] = [];
    let repeated = 0;
    body.customers.forEach((c, i) => {
      const phone = normalisePhone(c.phone);
      if (!phone) return void invalidRows.push(i + 1);
      if (people.has(phone)) return void repeated++;
      people.set(phone, { phone, name: c.name || null, ref: c.ref });
    });
    const result = await repo.invite(owner(res), s, [...people.values()], body.sendAt ?? null);
    res.status(202).json({ ...result, repeated, invalidRows });
  });

  return router;
}
