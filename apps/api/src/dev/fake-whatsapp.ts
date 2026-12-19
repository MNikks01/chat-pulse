import { createHmac, randomBytes } from "node:crypto";
import express from "express";
import { z } from "zod";

// Dev and CI only: stands in for Meta. It takes sends and answers with the signed status webhooks Meta would post.
const env = z
  .object({ PORT: z.coerce.number().default(4100), WEBHOOK_URL: z.url(), WHATSAPP_APP_SECRET: z.string().min(8) })
  .parse(process.env);
const Send = z.object({ to: z.string(), type: z.enum(["template", "text"]), biz_opaque_callback_data: z.string().optional() });

const app = express();
app.use(express.json({ limit: "64kb" }));
app.get("/healthz", (_req, res) => void res.json({ status: "ok" }));
app.post("/:version/:numberId/messages", (req, res) => {
  const m = Send.safeParse(req.body);
  if (!m.success) return void res.status(400).json({ error: { code: 100, message: "Invalid parameter" } });
  const id = `wamid.fake.${randomBytes(12).toString("hex")}`;
  res.json({ messaging_product: "whatsapp", messages: [{ id }] });
  // A number ending in 000 has stopped messages from businesses.
  const failed = m.data.to.endsWith("000");
  void report(req.params.numberId, id, m.data.biz_opaque_callback_data, failed ? ["failed"] : ["sent", "delivered", "read"]);
});

async function report(numberId: string, id: string, tag: string | undefined, statuses: string[]) {
  for (const status of statuses) {
    const errors = status === "failed" ? [{ code: 131050, title: "User stopped marketing messages" }] : undefined;
    const value = { metadata: { phone_number_id: numberId }, statuses: [{ id, status, biz_opaque_callback_data: tag, errors }] };
    const body = JSON.stringify({ object: "whatsapp_business_account", entry: [{ changes: [{ value, field: "messages" }] }] });
    const signature = `sha256=${createHmac("sha256", env.WHATSAPP_APP_SECRET).update(body).digest("hex")}`;
    await fetch(env.WEBHOOK_URL, {
      method: "POST",
      signal: AbortSignal.timeout(5_000),
      headers: { "content-type": "application/json", "x-hub-signature-256": signature },
      body,
    }).catch((err: unknown) => console.error("status webhook failed", err));
  }
}

const server = app.listen(env.PORT, () => console.log(`fake WhatsApp on :${env.PORT}`));
process.on("SIGTERM", () => server.close(() => process.exit(0)));
