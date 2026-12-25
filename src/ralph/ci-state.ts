// ---------------------------------------------------------------------------
// Pure verdict over a PR's checks, apart from ci.ts so it can be tested
// without loading the prompt.
// ---------------------------------------------------------------------------

import type { FailedJob, PrCheck } from "../github";

export type CiState = "passing" | "failing" | "pending" | "none";

/** Whether a check counts as CI, i.e. is not from the automated review's workflow. */
export function isCiCheck(check: PrCheck, ignoreWorkflow?: string): boolean {
  return ignoreWorkflow === undefined || check.workflow !== ignoreWorkflow;
}

/**
 * Where a PR's CI stands. Checks from `ignoreWorkflow` (the automated review)
 * are left out: the review is not CI, and the review loop handles it. Fails
 * fast — one red check is enough, without waiting on the rest.
 */
export function ciState(checks: PrCheck[], ignoreWorkflow?: string): CiState {
  const ci = checks.filter((c) => isCiCheck(c, ignoreWorkflow));
  if (ci.length === 0) return "none";
  if (ci.some((c) => c.bucket === "fail" || c.bucket === "cancel")) return "failing";
  if (ci.some((c) => c.bucket === "pending")) return "pending";
  return "passing";
}

/**
 * GitHub's reason for never starting a failed job (billing, a spending limit),
 * or undefined when the job ran. No commit can fix one of these. Having no steps
 * is not enough: a job whose workflow expressions fail to evaluate has none
 * either, and that is a code fix.
 */
export function neverStartedReason(job: FailedJob): string | undefined {
  if (job.steps.length > 0) return undefined;
  return job.annotations.find((message) => /\bjob was not started\b/i.test(message));
}
