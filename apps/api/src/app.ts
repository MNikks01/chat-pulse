import express from "express";
import type pg from "pg";
import pino from "pino";
import type { Config } from "./config.js";
import { bearerAuth, createBaseApp, finish, perMinute } from "./lib/http.js";
import { idempotency } from "./lib/idempotency.js";
import { createMetrics, type Metrics } from "./lib/metrics.js";
import { ApiKeyRepository } from "./modules/auth/repository.js";
import { healthRoutes } from "./modules/health/routes.js";
import { FeedbackRepository } from "./modules/feedback/repository.js";
import { feedbackRoutes } from "./modules/feedback/routes.js";
import { SurveyRepository } from "./modules/surveys/repository.js";
import { surveyRoutes } from "./modules/surveys/routes.js";
import { OutboxRepository } from "./modules/whatsapp/outbox.js";
import { whatsappRoutes } from "./modules/whatsapp/routes.js";

export interface AppDeps {
  config: Pick<
    Config,
    | "LOG_LEVEL"
    | "RATE_LIMIT_PER_MINUTE"
    | "WEBHOOK_RATE_LIMIT_PER_MINUTE"
    | "INVITE_RATE_LIMIT_PER_MINUTE"
    | "ANALYSE_DELAY_MS"
    | "TRUST_PROXY"
    | "CORS_ORIGINS"
    | "WHATSAPP_APP_SECRET"
    | "WHATSAPP_VERIFY_TOKEN"
  >;
  pool: pg.Pool;
  metrics?: Metrics;
  /** True once shutdown has begun, so readiness fails while in-flight requests drain. */
  isShuttingDown?: () => boolean;
}

const WEBHOOK = "/webhooks/whatsapp";

/** Composition root: wires modules together. HTTP lives in routes, logic in the domain files, SQL in repositories. */
export function buildApp({ config, pool, metrics = createMetrics(), isShuttingDown = () => false }: AppDeps) {
  const app = createBaseApp({
    logLevel: config.LOG_LEVEL,
    trustProxy: config.TRUST_PROXY,
    corsOrigins: config.CORS_ORIGINS,
    httpDuration: metrics.httpDuration,
    redact: ['req.headers["x-hub-signature-256"]'],
  });
  const keys = new ApiKeyRepository(pool);
  const authenticate = bearerAuth((k) => keys.findActiveId(k));
  const feedback = new FeedbackRepository(pool, config.ANALYSE_DELAY_MS);
  const surveys = new SurveyRepository(pool);
  const once = idempotency(pool);
  // The webhook signature is over the exact bytes Meta sent, so that parser keeps them.
  const webhookJson = express.json({ limit: "3mb", verify: (req, _res, buf) => void (req.rawBody = buf) });

  app.use(healthRoutes({ metrics, isShuttingDown, ping: () => pool.query("SELECT 1") }));
  app.use(WEBHOOK, perMinute(config.WEBHOOK_RATE_LIMIT_PER_MINUTE));
  const general = perMinute(config.RATE_LIMIT_PER_MINUTE);
  app.use((req, res, next) => (req.path === WEBHOOK ? next() : general(req, res, next)));
  app.use(
    whatsappRoutes({
      surveys,
      feedback,
      outbox: new OutboxRepository(pool),
      metrics,
      appSecret: config.WHATSAPP_APP_SECRET,
      verifyToken: config.WHATSAPP_VERIFY_TOKEN,
      json: webhookJson,
      log: pino({ level: config.LOG_LEVEL }),
    }),
  );
  app.use(express.json({ limit: "256kb" }));
  app.use(
    surveyRoutes({
      repo: surveys,
      authenticate,
      idempotency: once,
      inviteLimit: perMinute(config.INVITE_RATE_LIMIT_PER_MINUTE, (_req, res) => `key:${res.locals.apiKeyId}`),
    }),
  );
  app.use(feedbackRoutes({ pool, repo: feedback, surveys, authenticate }));
  return finish(app);
}
