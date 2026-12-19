import type { Metrics } from "../../lib/metrics.js";
import { backoffMs } from "../../lib/retry.js";
import { LlmError, type Llm } from "../llm/claude.js";
import type { FeedbackRepository, PendingAnalysis } from "./repository.js";
import { ruleSentiment, ruleThemes } from "./rules.js";

export interface AnalyseDeps {
  repo: Pick<FeedbackRepository, "analysed" | "retryAnalysis">;
  llm: Llm;
  metrics: Metrics;
  log: { warn(obj: object, msg: string): void };
  maxAttempts: number;
  random?: () => number;
}

/** Labels one comment. Claude when it is on; the word rules when it is off or keeps failing, so no comment stays unlabelled. */
export async function analyseComment(p: PendingAnalysis, d: AnalyseDeps): Promise<void> {
  let result: Parameters<FeedbackRepository["analysed"]>[1] | undefined;
  if (d.llm.enabled) {
    try {
      result = { ...(await d.metrics.track("anthropic", () => d.llm.analyse(p.comment, p.themes))), by: "claude" };
      d.metrics.llmCalls.inc({ purpose: "analyse", status: "ok" });
    } catch (err) {
      const retry = err instanceof LlmError && err.retryable && p.attempts < d.maxAttempts;
      d.metrics.llmCalls.inc({ purpose: "analyse", status: retry ? "retry" : "failed" });
      if (retry) return d.repo.retryAnalysis(p, backoffMs(p.attempts, d.random));
      d.log.warn({ err, responseId: p.id }, "Claude could not label a comment; using the word rules");
    }
  }
  result ??= { sentiment: ruleSentiment(p.comment), themes: ruleThemes(p.comment, p.themes), gist: null, by: "rules" };
  if (await d.repo.analysed(p, result)) d.metrics.comments.inc({ sentiment: result.sentiment, by: result.by });
}
