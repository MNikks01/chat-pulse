# Chat Pulse

One-question surveys on WhatsApp, sent after each order. The customer taps Good, Okay or Bad (or sends 0 to 10), then says why in their own words. Chat Pulse labels the sentiment and themes of every comment, in English, Hindi or Hinglish, and shows them on a dashboard.

![chat-pulse demo](docs/demo.gif)

## Features

- **Surveys:** CSAT with three buttons, or NPS with a typed number. Each has standard wording in English, Hindi and Hinglish that you can change. The API returns the template to submit to Meta. The question must name the customer and the order, because Meta treats feedback requests tied to an order as utility messages and generic ones as marketing.
- **Asking once:** a customer is asked once per order, and not again by any of the brand's surveys until the cooldown has passed (30 days by default). Sends can be scheduled up to 30 days ahead.
- **Answers as people write them:** button taps, typed ratings ("9/10", "९", "accha"), a comment with no rating, a rating and comment together ("7, box was torn"), and one thought split over several messages. "2 din late aaya" is read as a comment, not a score of 2. People who hide their number behind a WhatsApp username are matched by their WhatsApp user ID.
- **Opt-out:** STOP (also "band karo", "बंद करो") cancels what is queued and blocks later surveys. So does an opt-out that WhatsApp reports.
- **Sentiment and themes:** Claude labels each comment and sums it up in one English sentence. Without `ANTHROPIC_API_KEY`, or when Claude keeps failing, word rules for the three languages do the labelling. Every label shows who made it, and a person's correction is final.
- **Disagreements:** lists customers who tapped Good but wrote a complaint, or the reverse.

| Endpoint                                               | Auth      | Purpose                                                                               |
| ------------------------------------------------------ | --------- | ------------------------------------------------------------------------------------- |
| `GET /v1/brand`, `PUT /v1/brand`                       | API key   | Brand name and WhatsApp phone number ID                                               |
| `POST /v1/surveys` (`Idempotency-Key` supported)       | API key   | Create a survey                                                                       |
| `GET /v1/surveys`, `GET /v1/surveys/:id`               | API key   | List surveys; one survey with its Meta template                                       |
| `POST /v1/surveys/:id/invites` (`Idempotency-Key` too) | API key   | Ask up to 500 customers: says how many were invited or skipped, and why               |
| `GET /v1/surveys/:id/report?days=30`                   | API key   | Funnel, score, sentiment, themes, answers by day                                      |
| `GET /v1/responses`, `GET /v1/responses/:id`           | API key   | Answers (filter by survey, sentiment, theme, disagreement); one with its conversation |
| `PUT /v1/responses/:id/label`                          | API key   | Correct a sentiment or themes                                                         |
| `GET /webhooks/whatsapp`, `POST /webhooks/whatsapp`    | Signature | Meta's handshake; customer messages and delivery statuses                             |
| `GET /healthz`, `/readyz`, `/metrics`                  | no        | Liveness, readiness (Postgres; fails while draining), Prometheus                      |

Each API key is one brand and sees only its own data. Another brand's records return 404.

**Frontend:** built, because the sentiment dashboard is the product. `/` is the dashboard, `/responses` lists and filters answers, `/responses/:id` shows the conversation and corrects its label, and `/surveys` creates surveys and asks customers. The Next.js app calls the API server-side with one API key, which never reaches the browser. It has no login of its own: deploy it behind SSO or a VPN.

## Run

```bash
cp .env.example .env                          # set POSTGRES_PASSWORD
docker compose up -d --build --wait           # postgres, api on :3000, worker, web on :3001
docker compose exec api node dist/keys.js web # prints an API key once: put it in .env as WEB_API_KEY
docker compose up -d --wait web
```

**With WhatsApp:** set `WHATSAPP_TOKEN`, `WHATSAPP_APP_SECRET` and `WHATSAPP_VERIFY_TOKEN` from your Meta app, point its webhook at `/webhooks/whatsapp`, and get the survey's template approved. Without a token, messages are recorded as skipped.

**Without Meta:** set `WHATSAPP_APP_SECRET` to any 8 or more characters, `WHATSAPP_TOKEN=demo` and `WHATSAPP_BASE_URL=http://fake-whatsapp:4100`, then run `docker compose --profile demo up -d --wait`. The bundled stand-in accepts sends and posts back signed delivery statuses.

```bash
A=(-H "authorization: Bearer cpk_..." -H "content-type: application/json")
curl "${A[@]}" -X PUT localhost:3000/v1/brand -d '{"name":"Chai Co","waPhoneNumberId":"100200300"}'
curl "${A[@]}" localhost:3000/v1/surveys -d '{"name":"After delivery","language":"hinglish","templateName":"order_feedback"}'
curl "${A[@]}" localhost:3000/v1/surveys/1/invites -d '{"customers":[{"phone":"98100 99999","name":"Priya","ref":"#1042"}]}'
```

Development needs Node 24, pnpm 12 and Docker:

```bash
pnpm install && pnpm lint && pnpm typecheck && pnpm build
DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres pnpm test  # integration tests skip without it
scripts/smoke.sh http://localhost:3000 cpk_... <WHATSAPP_APP_SECRET>         # use a fresh key: it sets its own brand
cd apps/web && E2E_WA_SECRET=<WHATSAPP_APP_SECRET> pnpm e2e                  # Playwright against the running stack
```

## Tech

```
apps/api/   Express 5: TypeScript (ESM, strict), Postgres 17 via pg, zod, pino, prom-client, Sentry, Anthropic SDK
  src/modules/surveys/   brand, surveys, templates, invitations
  src/modules/feedback/  domain.ts (the conversation), rules.ts (word rules), analyse.ts, report.ts, responses
  src/modules/whatsapp/  webhook, Cloud API client, outbox, sender
  src/modules/auth/, health/, llm/
  src/worker.ts          sends messages and labels comments
  src/dev/               the WhatsApp stand-in for demos and CI
apps/web/   Next.js 16 (App Router, React 19, Tailwind 4), server-rendered; writes via server actions
ops/prometheus/  scrape config, p95/p99 recording rules, alerts
scripts/    smoke.sh, backup.sh, restore.sh, backup-restore-test.sh
```

**Type safety:** TypeScript strict with `noUncheckedIndexedAccess`, and typescript-eslint's type-checked rules. Every SQL query has a typed row. zod validates env, requests, webhooks, WhatsApp's and Claude's answers, and every API response the web app reads.

**Operations:**

- **No double messages:** replies and invitations are written in the same transaction as the change they report, then sent by the worker. Only a send that Meta certainly refused is retried. If a send times out or a worker dies mid-send, the message is marked `unconfirmed` and not resent; Meta's status webhook settles it.
- **Redeliveries:** each WhatsApp message id is handled once. If handling fails, the webhook returns 500 and Meta sends it again.
- **Timeouts:** WhatsApp 10 s, Claude 30 s, SQL statements 10 s.
- **Database pool:** `DB_POOL_MAX` is 10 per process. Keep (API + worker replicas) × 10 below Postgres `max_connections` (100 by default, so up to 9 processes).
- **Shutdown:** SIGTERM fails readiness, drains requests and the worker's jobs, then closes the pool under `SHUTDOWN_TIMEOUT_MS`. `docker compose stop` exits 0 for every app.
- **What to watch:** `ops/prometheus/alerts.yml` covers the API or worker down, 5xx rate, p99 latency, readiness, a stalled worker, queue backlog, failing Claude calls, and failing or undelivered WhatsApp messages. `docker compose --profile monitoring up` starts Prometheus on :9090. Errors go to Sentry when `SENTRY_DSN` is set.
- **Rollback:** images are tagged with the git SHA, so a rollback redeploys the previous tag. Migrations only add (expand, then contract in a later release), so the previous image still runs.
- **Backups:** `backup.sh` and `restore.sh` use `pg_dump` and `pg_restore`. `backup-restore-test.sh` restores into a scratch database and compares row counts.

**Security:** API keys are random, stored as SHA-256 hashes and shown once. Webhooks need Meta's HMAC signature over the raw body, compared in constant time. Rate limits apply per IP, and per key for invitations. Phone numbers are masked in the API and the console. Messages that do not belong to a survey are not stored. Phone numbers, long order numbers and email addresses are removed before a comment goes to Claude, and the comment is treated as data, never as instructions. CORS allows only `CORS_ORIGINS` (none by default). Credential headers are redacted from logs, and clients never see 5xx details. Containers run as non-root, read-only, with all capabilities dropped. `.trivyignore` lists two busybox findings that had no published fix, with an expiry date.

**Measured** (API and worker on the host, Postgres in Docker, MacBook, k6 for 45 s): 40 customers per second being asked, rating and commenting, alongside two batches of 100 invitations per second and 20 people on the dashboard. That is 9,413 requests at about 207 req/s with 0 failures. p95 was 43.7 ms for customers, 70.8 ms for batches and 44.0 ms for the dashboard. The worker had sent or settled every message and labelled every comment by the end.

**Label accuracy:** the word rules get 34 of 40 sample comments right (`apps/api/eval/comments.json`). The samples and the rules were written together, so expect less on real comments. They miss sarcasm ("Waah, kya service hai. 10 din baad bhi order nahi aaya") and complaints without a negative word.

## Tradeoffs

- **Not run live:** there was no Meta account or Anthropic key here. Sending was tested against the stand-in, and Claude's labelling against a stub, so its accuracy is not measured.
- **Text only:** voice notes and photos get a reply asking for text.
- **One follow-up question:** no branching or multi-question surveys.
- **Templates are submitted by hand:** the API shows the JSON, and Meta approves it outside Chat Pulse.
- **Opt-in is the brand's job:** Chat Pulse honours opt-outs but does not collect consent.
- **Opting out is final here:** there is no endpoint to opt a customer back in.
- **No retention limit:** comments and phone numbers stay until deleted in the database.
- **Reports are computed on request:** fast at the size tested (28 ms for a survey with 9,700 responses in a database of 300,000). Much larger brands would need daily totals.
