import { createHmac, randomInt } from "node:crypto";
import { expect, test } from "@playwright/test";

const API = process.env.E2E_API_URL ?? "http://localhost:3000";
const SECRET = process.env.E2E_WA_SECRET ?? "";

test("create a survey, ask a customer, read their answer and correct its label", async ({ page, request }) => {
  const tag = String(randomInt(10_000_000, 99_999_999));
  const number = `88${tag}`;
  const phone = `9198${tag}`;
  let seq = 0;
  const hook = async (message: object) => {
    const value = { metadata: { phone_number_id: number }, messages: [{ id: `wamid.e2e.${tag}.${seq++}`, from: phone, ...message }] };
    const body = JSON.stringify({ object: "whatsapp_business_account", entry: [{ changes: [{ value }] }] });
    const signature = `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}`;
    const res = await request.post(`${API}/webhooks/whatsapp`, {
      headers: { "content-type": "application/json", "x-hub-signature-256": signature },
      data: Buffer.from(body),
    });
    expect(await res.json()).toEqual({ handled: 1 });
  };

  await page.goto("/surveys");
  await page.getByLabel("WhatsApp phone number ID (from Meta)").fill(number);
  await page.locator("form", { hasText: "Brand" }).getByLabel("Name", { exact: true }).fill("E2E Tea");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved")).toBeVisible();

  const form = page.locator("form", { hasText: "New survey" });
  await form.getByLabel("Name", { exact: true }).fill(`E2E ${tag}`);
  await form.getByLabel("WhatsApp template name").fill("order_feedback");
  await form.getByRole("button", { name: "Create survey" }).click();
  await page.getByRole("link", { name: `E2E ${tag}` }).click();

  await page.getByLabel("One customer per line").fill(`+${phone}, #${tag}, Asha\n12, #bad`);
  await page.getByRole("button", { name: "Send on WhatsApp" }).click();
  await expect(page.getByText("1 invited. Skipped: 1 with a phone number we could not read (customer 2)")).toBeVisible();

  await hook({ type: "text", text: { body: "Good" } });
  await hook({ type: "text", text: { body: "Box was torn, very bad <b>packing</b>" } });

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "What customers say" })).toBeVisible();
  await expect(page.getByText("<b>packing</b>")).toBeVisible();
  await expect(async () => {
    await page.reload();
    await expect(page.getByText("1 customer rated one way and wrote the other.")).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 60_000 });
  await page.getByRole("link", { name: "Read them" }).click();
  await page.getByRole("link", { name: "Asha" }).click();
  await expect(page.getByText("What did you like most?")).toBeVisible();

  const label = page.getByLabel("Sentiment");
  await expect(label).toHaveCSS("border-top-width", "1px"); // styled: the class string came through
  await label.selectOption("neutral");
  await page.getByRole("button", { name: "Save label" }).click();
  await expect(page.getByText("Labelled by a person")).toBeVisible();
});
