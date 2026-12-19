// k6 run -e BASE_URL=http://localhost:3000 -e API_KEY=cpk_... -e SECRET=<WHATSAPP_APP_SECRET> apps/api/load/k6.js
// Customers answering on WhatsApp (signed webhooks, some redelivered) while the shop sends batches of invitations and
// the team reads the dashboard.
import http from "k6/http";
import crypto from "k6/crypto";
import { check, sleep } from "k6";

const BASE = __ENV.BASE_URL || "http://localhost:3000";
const SECRET = __ENV.SECRET;
const AUTH = { headers: { authorization: `Bearer ${__ENV.API_KEY}`, "content-type": "application/json" } };
const NUMBER = "5550001";
const COMMENTS = [
  "Box was torn aur 3 din late aaya",
  "Bahut accha product hai, paisa vasool",
  "Fast delivery, great packaging",
  "theek thaak hai",
];

export const options = {
  scenarios: {
    customers: { executor: "constant-arrival-rate", exec: "customer", rate: 40, timeUnit: "1s", duration: "40s", preAllocatedVUs: 60 },
    shop: { executor: "constant-arrival-rate", exec: "shop", rate: 2, timeUnit: "1s", duration: "40s", preAllocatedVUs: 5 },
    team: {
      executor: "ramping-vus",
      exec: "team",
      stages: [
        { duration: "10s", target: 20 },
        { duration: "30s", target: 20 },
        { duration: "5s", target: 0 },
      ],
    },
  },
  thresholds: {
    http_req_failed: ["rate<0.01"],
    "http_req_duration{scenario:customers}": ["p(95)<200"],
    "http_req_duration{scenario:shop}": ["p(95)<500"],
    "http_req_duration{scenario:team}": ["p(95)<300"],
    checks: ["rate>0.99"],
  },
};

const phone = () => `9198${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;
const invite = (survey, customers) => http.post(`${BASE}/v1/surveys/${survey}/invites`, JSON.stringify({ customers }), AUTH);

export function setup() {
  http.put(`${BASE}/v1/brand`, JSON.stringify({ name: "Load Test Tea", waPhoneNumberId: NUMBER }), AUTH);
  const body = { name: `Load ${Date.now()}`, templateName: "order_feedback", cooldownDays: 0 };
  return { survey: http.post(`${BASE}/v1/surveys`, JSON.stringify(body), AUTH).json("id") };
}

function webhook(id, from, text) {
  const body = JSON.stringify({
    object: "whatsapp_business_account",
    entry: [
      { changes: [{ value: { metadata: { phone_number_id: NUMBER }, messages: [{ id, from, type: "text", text: { body: text } }] } }] },
    ],
  });
  const sig = crypto.hmac("sha256", SECRET, body, "hex");
  return http.post(`${BASE}/webhooks/whatsapp`, body, {
    headers: { "content-type": "application/json", "x-hub-signature-256": `sha256=${sig}` },
  });
}

export function customer({ survey }) {
  const from = phone();
  check(invite(survey, [{ phone: from, ref: `#${from}` }]), { invited: (r) => r.status === 202 });
  check(webhook(`k6.${from}.0`, from, Math.random() < 0.7 ? "Good" : "Bad"), { "rating taken": (r) => r.json("handled") === 1 });
  if (__ITER % 10 === 0) check(webhook(`k6.${from}.0`, from, "Good"), { "redelivery dropped": (r) => r.json("handled") === 0 });
  check(webhook(`k6.${from}.1`, from, COMMENTS[__ITER % COMMENTS.length]), { "comment taken": (r) => r.json("handled") === 1 });
}

export function shop({ survey }) {
  const customers = Array.from({ length: 100 }, () => ({ phone: phone(), ref: `#b${Math.random()}` }));
  check(invite(survey, customers), { "batch invited": (r) => r.status === 202 });
}

export function team({ survey }) {
  const res = http.batch([
    ["GET", `${BASE}/v1/surveys/${survey}/report`, null, AUTH],
    ["GET", `${BASE}/v1/responses?survey=${survey}&commented=true&limit=8`, null, AUTH],
    ["GET", `${BASE}/v1/responses?sentiment=negative&limit=50`, null, AUTH],
  ]);
  check(res, { "dashboard 200": (rs) => Object.values(rs).every((r) => r.status === 200) });
  sleep(0.5);
}
