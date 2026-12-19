import { describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config.js";

describe("loadConfig", () => {
  it("applies safe defaults", () => {
    const c = loadConfig({ DATABASE_URL: "postgres://u:p@localhost:5432/db" });
    expect(c).toMatchObject({
      PORT: 3000,
      MODEL: "claude-opus-5-5",
      WHATSAPP_API_VERSION: "v27.0",
      WEBHOOK_RATE_LIMIT_PER_MINUTE: 3000,
      ANALYSE_DELAY_MS: 20_000,
      INVITE_RATE_LIMIT_PER_MINUTE: 60,
    });
    expect(c.ANTHROPIC_API_KEY).toBeUndefined();
    expect(c.WHATSAPP_APP_SECRET).toBeUndefined();
  });
  it("treats empty strings as unset", () => {
    const c = loadConfig({ DATABASE_URL: "postgres://x/db", ANTHROPIC_API_KEY: "", WHATSAPP_TOKEN: "" });
    expect(c.ANTHROPIC_API_KEY).toBeUndefined();
    expect(c.WHATSAPP_TOKEN).toBeUndefined();
  });
  it("fails fast on bad values", () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL/);
    expect(() => loadConfig({ DATABASE_URL: "postgres://x/db", WORKER_CONCURRENCY: "0" })).toThrow(/WORKER_CONCURRENCY/);
    expect(() => loadConfig({ DATABASE_URL: "postgres://x/db", WHATSAPP_APP_SECRET: "short" })).toThrow(/WHATSAPP_APP_SECRET/);
    expect(() => loadConfig({ DATABASE_URL: "postgres://x/db", WHATSAPP_API_VERSION: "latest" })).toThrow(/WHATSAPP_API_VERSION/);
  });
});
