import { createHmac } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp, type AppDeps } from "../../src/app.js";
import { createMetrics } from "../../src/lib/metrics.js";
import { migrate } from "../../src/lib/migrate.js";
import { ApiKeyRepository } from "../../src/modules/auth/repository.js";
import { analyseComment } from "../../src/modules/feedback/analyse.js";
import { FeedbackRepository } from "../../src/modules/feedback/repository.js";
import { LlmError, noLlm, type Llm } from "../../src/modules/llm/claude.js";
import { SendError, type Outgoing, type WhatsApp } from "../../src/modules/whatsapp/client.js";
import { OutboxRepository } from "../../src/modules/whatsapp/outbox.js";
import { sendMessage } from "../../src/modules/whatsapp/sender.js";
import { inject } from "../inject.js";

const adminUrl = process.env.DATABASE_URL;
const dbName = `chatpulse_test_${process.pid}_${Date.now()}`;
const SECRET = "test-app-secret";
const NUMBER = "100200300";
const config: AppDeps["config"] = {
  LOG_LEVEL: "silent",
  RATE_LIMIT_PER_MINUTE: 10_000,
  WEBHOOK_RATE_LIMIT_PER_MINUTE: 10_000,
  INVITE_RATE_LIMIT_PER_MINUTE: 1000,
  ANALYSE_DELAY_MS: 0,
  TRUST_PROXY: false,
  CORS_ORIGINS: [],
  WHATSAPP_APP_SECRET: SECRET,
  WHATSAPP_VERIFY_TOKEN: "verify-me-please",
};
interface Summary {
  id: number;
  ref: string;
  state: string;
  score: number | null;
  rating: string | null;
  comment: string | null;
  sentiment: string | null;
  themes: string[];
  gist: string | null;
  analysedBy: string | null;
  delivery: string;
  customer: { name: string | null; phone: string };
}

describe.skipIf(!adminUrl)("feedback over WhatsApp (Postgres)", () => {
  let admin: pg.Pool;
  let pool: pg.Pool;
  let app: ReturnType<typeof buildApp>;
  let repo: FeedbackRepository;
  let outbox: OutboxRepository;
  let key: string;
  let otherKey: string;
  let survey: number;
  const sent: Outgoing[] = [];
  const fake: WhatsApp = { enabled: true, send: (_n, m) => Promise.resolve(`wamid.out.${sent.push(m)}`) };

  const auth = (k: string) => ({ authorization: `Bearer ${k}` });
  const post = (url: string, payload: object, k = key, headers: Record<string, string> = {}) =>
    inject(app, { method: "POST", url, headers: { ...auth(k), ...headers }, payload });
  const put = (url: string, payload: object, k = key) => inject(app, { method: "PUT", url, headers: auth(k), payload });
  const get = (url: string, k = key) => inject(app, { url, headers: auth(k) });

  const flush = async (whatsapp = fake) => {
    const d = {
      outbox,
      optOut: (o: number, phone: string) => repo.optOut(o, { phone }),
      whatsapp,
      metrics: createMetrics(),
      log: { error() {} },
      maxAttempts: 3,
      random: () => 0,
    };
    for (const m of await outbox.claim(500, 60_000)) await sendMessage(m, d);
  };
  const label = async (llm: Llm = noLlm) => {
    for (const p of await repo.claimAnalysis(100, 60_000))
      await analyseComment(p, { repo, llm, metrics: createMetrics(), log: { warn() {} }, maxAttempts: 2, random: () => 0 });
  };
  const hook = (value: object, number = NUMBER, secret = SECRET) => {
    const body = JSON.stringify({
      object: "whatsapp_business_account",
      entry: [{ changes: [{ value: { metadata: { phone_number_id: number }, ...value } }] }],
    });
    return inject(app, {
      method: "POST",
      url: "/webhooks/whatsapp",
      headers: {
        "content-type": "application/json",
        "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`,
      },
      payload: body,
    });
  };
  let seq = 0;
  const text = (from: string, body: string) => ({ id: `wamid.${++seq}`, from, type: "text", text: { body } });
  const tap = (from: string | undefined, id: number, choice: string, userId?: string) => ({
    id: `wamid.${++seq}`,
    ...(from ? { from } : {}),
    ...(userId ? { from_user_id: userId } : {}),
    type: "button",
    button: { payload: `cp:${id}:${choice}`, text: choice },
  });
  const say = async (...messages: object[]) => expect((await hook({ messages })).statusCode).toBe(200);
  const invite = async (customers: object[], s = survey, k = key) => {
    const r = await post(`/v1/surveys/${s}/invites`, { customers }, k);
    expect(r.statusCode, r.body).toBe(202);
    return r.json() as Record<string, number> & { invalidRows: number[] };
  };
  const find = async (ref: string): Promise<Summary> => {
    const { responses } = (await get("/v1/responses?limit=100")).json() as { responses: Summary[] };
    return responses.find((r) => r.ref === ref)!;
  };
  const texts = async (phone: string) =>
    (
      await pool.query<{ body: string; status: string }>(
        "SELECT o.body, o.status FROM outbox o JOIN customers c ON c.id = o.customer_id WHERE c.phone = $1 ORDER BY o.id",
        [phone],
      )
    ).rows;
  const makeSurvey = async (over: object, k = key) => {
    const r = await post("/v1/surveys", { name: `s${++seq}`, templateName: "order_feedback", cooldownDays: 0, ...over }, k);
    expect(r.statusCode, r.body).toBe(201);
    return (r.json() as { id: number }).id;
  };

  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: adminUrl });
    await admin.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(adminUrl!);
    url.pathname = `/${dbName}`;
    pool = new pg.Pool({ connectionString: url.toString() });
    for (const p of [admin, pool]) p.on("error", () => {});
    expect(await migrate(pool)).toEqual(["001_init.sql", "002_idempotency.sql"]);
    expect(await migrate(pool)).toEqual([]);
    const keys = new ApiKeyRepository(pool);
    key = await keys.create("test");
    otherKey = await keys.create("other");
    repo = new FeedbackRepository(pool, 0);
    outbox = new OutboxRepository(pool);
    app = buildApp({ config, pool });
    expect((await put("/v1/brand", { name: "Chai Co", waPhoneNumberId: NUMBER })).statusCode).toBe(200);
    survey = await makeSurvey({ name: "Post-delivery" });
  });
  afterAll(async () => {
    await pool?.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    await admin?.end();
  });

  it("runs a survey end to end: template, tap, follow-up, comment in two messages, label, report", async () => {
    const phone = "919811111111";
    expect(await invite([{ phone: "98111 11111", name: "Priya", ref: "#1" }])).toMatchObject({ invited: 1 });
    await flush();
    const { id } = await find("#1");
    expect(sent.at(-1)).toMatchObject({ to: phone, content: { template: { params: ["Priya", "#1"] } } });
    const tag = sent.at(-1)!.tag;
    await hook({ statuses: [{ status: "read", biz_opaque_callback_data: tag }] });
    await hook({ statuses: [{ status: "delivered", biz_opaque_callback_data: tag }] }); // out of order
    expect((await find("#1")).delivery).toBe("read");

    await say(tap(phone, id, "bad"));
    expect(await find("#1")).toMatchObject({ state: "rated", score: 1, rating: "negative" });
    await say(text(phone, "Box was torn"));
    await say(text(phone, "aur 3 din late bhi"));
    await label();
    expect(await find("#1")).toMatchObject({
      state: "commented",
      comment: "Box was torn\naur 3 din late bhi",
      sentiment: "negative",
      themes: ["delivery", "packaging"],
      analysedBy: "rules",
      customer: { name: "Priya", phone: "+91 •••••••111" },
    });
    const outs = await texts(phone);
    expect(outs).toHaveLength(3); // invitation, "what went wrong", one thank-you
    const detail = (await get(`/v1/responses/${id}`)).json() as { conversation: { direction: string; text: string }[] };
    expect(detail.conversation.map((c) => c.direction)).toEqual(["out", "in", "out", "in", "out", "in"]);
    expect(detail.conversation[0]!.text).toBe("Hi Priya, your order #1 has been delivered. How was it?");

    const report = (await get(`/v1/surveys/${survey}/report`)).json() as object;
    expect(report).toMatchObject({
      funnel: { invited: 1, delivered: 1, read: 1, answered: 1, commented: 1 },
      score: { metric: "csat", value: 0 },
      sentiment: { negative: 1 },
      trend: [{ negative: 1 }],
    });
  });

  it("drops redeliveries and handles concurrent copies once", async () => {
    const phone = "919822222222";
    await invite([{ phone, ref: "#2" }]);
    const m = text(phone, "lovely tea");
    await Promise.all([say(m), say(m), say(m)]);
    await say(m);
    expect((await find("#2")).comment).toBe("lovely tea");
    expect((await texts(phone)).filter((t) => t.body.startsWith("Thank you"))).toHaveLength(1);
  });

  it("matches a tap from someone whose number WhatsApp hides, then their next message by user id", async () => {
    const phone = "919833333333";
    await invite([{ phone, ref: "#3" }]);
    const { id } = await find("#3");
    await say(tap(undefined, id, "good", "IN.333"));
    await say({ id: `wamid.${++seq}`, from_user_id: "IN.333", type: "text", text: { body: "Great taste" } });
    expect(await find("#3")).toMatchObject({ rating: "positive", comment: "Great taste" });
  });

  it("honours STOP at once, for queued and future invitations, and from strangers", async () => {
    const phone = "919844444444";
    await invite([{ phone, ref: "#4" }]);
    const second = await makeSurvey({});
    await invite([{ phone, ref: "#4b" }], second); // still queued when they say stop
    await say(text(phone, "STOP"));
    const outs = await texts(phone);
    expect(outs.map((o) => o.status)).toEqual(["cancelled", "cancelled", "queued"]);
    expect(outs[2]!.body).toMatch(/won't get feedback messages/);
    expect(await invite([{ phone, ref: "#5" }])).toMatchObject({ invited: 0, optedOut: 1 });
    await say(text("919844440000", "stop"));
    expect(await invite([{ phone: "919844440000", ref: "#6" }])).toMatchObject({ optedOut: 1 });
  });

  it("records an opt-out that arrives as a failed status", async () => {
    const phone = "919855555555";
    await invite([{ phone, ref: "#7" }]);
    await flush();
    await hook({
      statuses: [{ status: "failed", biz_opaque_callback_data: sent.at(-1)!.tag, errors: [{ code: 131050, title: "Stopped" }] }],
    });
    expect((await find("#7")).delivery).toBe("failed");
    expect(await invite([{ phone, ref: "#8" }])).toMatchObject({ optedOut: 1 });
  });

  it("asks each customer once per order and respects the cooldown, even from concurrent batches", async () => {
    const s = await makeSurvey({ cooldownDays: 30 });
    const people = Array.from({ length: 40 }, (_, i) => ({ phone: `9198600000${String(i).padStart(2, "0")}`, ref: `#c${i}` }));
    const results = await Promise.all([invite(people, s), invite([...people].reverse(), s), invite(people.slice(0, 20), s)]);
    expect(results.reduce((n, r) => n + r.invited!, 0)).toBe(40);
    expect(await invite([{ phone: people[0]!.phone, ref: "#c0" }], s)).toMatchObject({ alreadyAsked: 1 });
    expect(await invite([{ phone: people[0]!.phone, ref: "#another" }], s)).toMatchObject({ coolingDown: 1 });
    const mixed = await invite(
      [
        { phone: "nope", ref: "a" },
        { phone: "9860000099", ref: "b" },
        { phone: "+919860000099", ref: "c" },
      ],
      s,
    );
    expect(mixed).toMatchObject({ invited: 1, repeated: 1, invalidRows: [1] });
  });

  it("holds scheduled invitations, and does not pin a message on one that has not gone out", async () => {
    const phone = "919866666666";
    const r = await post(`/v1/surveys/${survey}/invites`, {
      customers: [{ phone, ref: "#9" }],
      sendAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    expect(r.json()).toMatchObject({ invited: 1 });
    expect((await outbox.claim(500, 60_000)).some((m) => m.to === phone)).toBe(false);
    await say(text(phone, "hello?"));
    expect((await find("#9")).comment).toBeNull();
    const kept = await pool.query("SELECT 1 FROM inbound WHERE text = 'hello?'");
    expect(kept.rowCount).toBe(0); // a message outside a survey is not stored
    expect(
      (await post(`/v1/surveys/${survey}/invites`, { customers: [{ phone, ref: "x" }], sendAt: "2099-01-01T00:00:00Z" })).statusCode,
    ).toBe(400);
  });

  it("settles a message whose worker died as unconfirmed, then lets a status correct it", async () => {
    const phone = "919877777777";
    await invite([{ phone, ref: "#10" }]);
    const claimed = (await outbox.claim(500, -1)).find((m) => m.to === phone)!;
    expect(await outbox.settleLost()).toBeGreaterThan(0);
    expect((await find("#10")).delivery).toBe("unconfirmed");
    expect((await outbox.claim(500, 60_000)).some((m) => m.id === claimed.id)).toBe(false);
    await hook({ statuses: [{ status: "delivered", biz_opaque_callback_data: `cpo:${claimed.id}` }] });
    expect((await find("#10")).delivery).toBe("delivered");
    await outbox.done(claimed.id, "sent", { providerId: "wamid.late" }); // a late result does not move it back
    expect((await find("#10")).delivery).toBe("delivered");
  });

  it("retries a refused send and records a timed-out one as unconfirmed", async () => {
    await flush();
    const phone = "919888888880";
    await invite([{ phone, ref: "#11" }]);
    const failing = (failure: "retry" | "unconfirmed"): WhatsApp => ({
      enabled: true,
      send: () => Promise.reject(new SendError("x", failure)),
    });
    await flush(failing("retry"));
    expect((await find("#11")).delivery).toBe("queued");
    await flush(failing("unconfirmed"));
    expect((await find("#11")).delivery).toBe("unconfirmed");
  });

  it("labels with Claude, retries, falls back to the rules, and drops a label for an outdated comment", async () => {
    await label(); // comments left by earlier tests
    const phone = "919899999999";
    const llm = (analyse: Llm["analyse"]): Llm => ({ enabled: true, analyse });
    const good = llm(() => Promise.resolve({ sentiment: "negative", themes: ["support"], gist: "Nobody answers the phone." }));
    await invite([{ phone, ref: "#12" }]);
    const { id } = await find("#12");
    await say(tap(phone, id, "good"), text(phone, "Waah, kya service hai"));
    const overloaded = llm(() => Promise.reject(new LlmError("overloaded", true)));
    await label(overloaded);
    expect((await find("#12")).sentiment).toBeNull();
    await label(good);
    expect(await find("#12")).toMatchObject({
      sentiment: "negative",
      themes: ["support"],
      gist: "Nobody answers the phone.",
      analysedBy: "claude",
    });
    const mismatch = (await get("/v1/responses?mismatch=true")).json() as { responses: Summary[] };
    expect(mismatch.responses.map((r) => r.ref)).toEqual(["#12"]);

    await say(text(phone, "sorry, phone utha liya, sab accha"));
    const [stale] = await repo.claimAnalysis(100, 60_000);
    await say(text(phone, "thank you"));
    expect(await repo.analysed(stale!, { sentiment: "negative", themes: [], gist: null, by: "claude" })).toBe(false);
    await label(overloaded);
    await label(overloaded); // second failure is the last attempt
    expect(await find("#12")).toMatchObject({ analysedBy: "rules", sentiment: "positive" });
  });

  it("keeps a person's correction, even when the customer adds more", async () => {
    const r = await find("#1");
    expect((await put(`/v1/responses/${r.id}/label`, { sentiment: "neutral", themes: ["price"] })).statusCode).toBe(204);
    await say(text("919811111111", "worst worst worst"));
    await label();
    expect(await find("#1")).toMatchObject({ sentiment: "neutral", themes: ["price"], analysedBy: "person" });
    expect((await put(`/v1/responses/${r.id}/label`, { sentiment: "neutral", themes: ["nope"] })).statusCode).toBe(400);
    expect((await put(`/v1/responses/${(await find("#9")).id}/label`, { sentiment: "neutral" })).statusCode).toBe(409);
    expect((await get(`/v1/surveys/${survey}/report`)).json()).toMatchObject({ corrected: 1 });
  });

  it("scores NPS from typed numbers", async () => {
    const s = await makeSurvey({ metric: "nps", language: "hi" });
    const nums = ["10", "9/10", "७", "3, बहुत देर से आया"];
    await invite(
      nums.map((_, i) => ({ phone: `91987000000${i}`, ref: `#n${i}` })),
      s,
    );
    for (const [i, n] of nums.entries()) await say(text(`91987000000${i}`, n));
    expect((await get(`/v1/surveys/${s}/report?days=7`)).json()).toMatchObject({
      score: { metric: "nps", value: 25, ratings: { positive: 2, neutral: 1, negative: 1 } },
    });
  });

  it("filters and pages responses", async () => {
    const refs = async (q: string) => ((await get(`/v1/responses?${q}`)).json() as { responses: Summary[] }).responses.map((r) => r.ref);
    expect(await refs("theme=price")).toEqual(["#1"]);
    expect(await refs(`survey=${survey}&commented=true&sentiment=neutral`)).toEqual(["#1"]);
    expect(await refs("limit=2")).toHaveLength(2);
    expect(await refs("limit=2&offset=2")).not.toEqual(await refs("limit=2"));
    for (const q of ["limit=101", "sentiment=angry", "survey=x", "offset=-1"])
      expect((await get(`/v1/responses?${q}`)).statusCode, q).toBe(400);
  });

  it("keeps brands apart", async () => {
    const { id } = await find("#1");
    for (const url of [`/v1/surveys/${survey}`, `/v1/surveys/${survey}/report`, `/v1/responses/${id}`])
      expect((await get(url, otherKey)).statusCode, url).toBe(404);
    expect((await post(`/v1/surveys/${survey}/invites`, { customers: [{ phone: "919800000000", ref: "x" }] }, otherKey)).statusCode).toBe(
      404,
    );
    expect((await put(`/v1/responses/${id}/label`, { sentiment: "positive" }, otherKey)).statusCode).toBe(404);
    expect((await get("/v1/responses", otherKey)).json()).toMatchObject({ responses: [] });
    expect((await put("/v1/brand", { name: "Copycat", waPhoneNumberId: NUMBER }, otherKey)).statusCode).toBe(409);
    // Another brand's number cannot touch this brand's survey, even with a real payload or tag.
    expect((await put("/v1/brand", { name: "Other", waPhoneNumberId: "999888777" }, otherKey)).statusCode).toBe(200);
    const before = await find("#3");
    await hook(
      { messages: [tap("919833333333", before.id, "bad")], statuses: [{ status: "failed", biz_opaque_callback_data: "cpo:1" }] },
      "999888777",
    );
    expect(await find("#3")).toEqual(before);
  });

  it("refuses missing and wrong keys, unsigned webhooks and bad input", async () => {
    for (const url of ["/v1/brand", "/v1/surveys", "/v1/responses"]) {
      expect((await inject(app, url)).statusCode).toBe(401);
      expect((await get(url, "cpk_wrong")).statusCode).toBe(401);
    }
    expect((await hook({ messages: [text("919811111111", "x")] }, NUMBER, "wrong-secret")).statusCode).toBe(401);
    expect((await hook({ messages: [{ id: 1 }] })).statusCode).toBe(400);
    expect((await inject(app, "/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=no&hub.challenge=1")).statusCode).toBe(403);
    expect((await inject(app, "/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=verify-me-please&hub.challenge=77")).body).toBe("77");
    expect((await post("/v1/surveys", { name: "Post-delivery", templateName: "t" })).statusCode).toBe(409);
    expect((await post("/v1/surveys", { name: "x", templateName: "Not Valid" })).statusCode).toBe(400);
    expect((await post(`/v1/surveys/${survey}/invites`, { customers: [] })).statusCode).toBe(400);
    const many = Array.from({ length: 501 }, () => ({ phone: "9811111111", ref: "x" }));
    expect((await post(`/v1/surveys/${survey}/invites`, { customers: many })).statusCode).toBe(400);
  });

  it("replays an idempotent invite without asking twice", async () => {
    const headers = { "idempotency-key": "invite-batch-0001" };
    const body = { customers: [{ phone: "919812121212", ref: "#20" }] };
    const first = await post(`/v1/surveys/${survey}/invites`, body, key, headers);
    const again = await post(`/v1/surveys/${survey}/invites`, body, key, headers);
    expect(first.json()).toMatchObject({ invited: 1 });
    expect(again.json()).toEqual(first.json());
    expect(again.headers["idempotent-replayed"]).toBe("true");
    expect(
      (await post(`/v1/surveys/${survey}/invites`, { customers: [{ phone: "919812121213", ref: "#21" }] }, key, headers)).statusCode,
    ).toBe(422);
  });

  it("limits invites per key, answers 503 without the app secret, and hides database errors", async () => {
    const tight = buildApp({ config: { ...config, INVITE_RATE_LIMIT_PER_MINUTE: 1, WHATSAPP_APP_SECRET: undefined }, pool });
    const req = {
      method: "POST" as const,
      url: "/v1/surveys/999999/invites",
      headers: auth(key),
      payload: { customers: [{ phone: "9811111111", ref: "x" }] },
    };
    expect((await inject(tight, req)).statusCode).toBe(404);
    expect((await inject(tight, req)).statusCode).toBe(429);
    expect((await inject(tight, { method: "POST", url: "/webhooks/whatsapp", payload: {} })).statusCode).toBe(503);
    const dead = new pg.Pool({ connectionString: "postgres://x:x@127.0.0.1:1/x", connectionTimeoutMillis: 200 });
    const broken = buildApp({ config, pool: dead });
    const res = await inject(broken, { url: "/v1/surveys", headers: auth(key) });
    expect(res.statusCode).toBe(500);
    expect(res.body).not.toMatch(/ECONNREFUSED|127\.0\.0\.1/);
    expect((await inject(broken, "/readyz")).statusCode).toBe(503);
    expect((await inject(broken, "/healthz")).statusCode).toBe(200);
    expect((await inject(buildApp({ config, pool, isShuttingDown: () => true }), "/readyz")).statusCode).toBe(503);
    await dead.end();
  });
});
