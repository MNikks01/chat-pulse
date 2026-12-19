import { Router, type RequestHandler } from "express";
import type pg from "pg";
import { IdParams } from "../../lib/params.js";
import type { SurveyRepository } from "../surveys/repository.js";
import { surveyReport } from "./report.js";
import type { FeedbackRepository } from "./repository.js";
import { LabelIn, ReportQuery, ResponseQuery } from "./schemas.js";

export interface FeedbackRouteDeps {
  pool: pg.Pool;
  repo: FeedbackRepository;
  surveys: Pick<SurveyRepository, "get">;
  authenticate: RequestHandler;
}

export function feedbackRoutes({ pool, repo, surveys, authenticate }: FeedbackRouteDeps): Router {
  const router = Router();
  const owner = (res: { locals: { apiKeyId?: number } }) => res.locals.apiKeyId!;

  router.get("/v1/surveys/:id/report", authenticate, async (req, res) => {
    const survey = await surveys.get(owner(res), IdParams.parse(req.params).id);
    if (!survey) return void res.status(404).json({ error: "Not found" });
    res.json(await surveyReport(pool, owner(res), survey, ReportQuery.parse(req.query).days));
  });

  router.get("/v1/responses", authenticate, async (req, res) => {
    const q = ResponseQuery.parse(req.query);
    res.json({ limit: q.limit, offset: q.offset, responses: await repo.list(owner(res), q) });
  });
  router.get("/v1/responses/:id", authenticate, async (req, res) => {
    const r = await repo.get(owner(res), IdParams.parse(req.params).id);
    if (!r) return void res.status(404).json({ error: "Not found" });
    res.json(r);
  });
  router.put("/v1/responses/:id/label", authenticate, async (req, res) => {
    const r = await repo.relabel(owner(res), IdParams.parse(req.params).id, LabelIn.parse(req.body));
    if (r === "not_found") return void res.status(404).json({ error: "Not found" });
    if (r === "no_comment") return void res.status(409).json({ error: "This customer has not written a comment" });
    if (r === "bad_theme") return void res.status(400).json({ error: "themes must come from the survey's own list" });
    res.status(204).end();
  });

  return router;
}
