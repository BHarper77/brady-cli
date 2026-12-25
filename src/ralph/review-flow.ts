// ---------------------------------------------------------------------------
// The review phase's control flow, apart from review.ts so the stopping rules
// can be tested without GitHub, git, or an agent.
// ---------------------------------------------------------------------------

/**
 * Why the review phase stopped:
 * - `clean`: the branch's final commit was reviewed and no comment is open;
 * - `no-review`: no comment is open, but the final commit was never reviewed;
 * - `open`: comments are left for a person, because the round cap ran out or
 *   the fix agents neither changed anything nor answered;
 * - `dry-run`: triage reported its verdicts and stopped;
 * - `aborted`: the comments could not be read or judged. The one failure.
 */
export type ReviewOutcome = "clean" | "no-review" | "open" | "dry-run" | "aborted";

export type ReviewResult<C> = {
  outcome: ReviewOutcome;
  /** Comments still open when the phase stopped. */
  open: C[];
};

export type ReviewSteps<C> = {
  /** Sha of the branch on the remote, or undefined if unreadable. */
  head: () => string | undefined;
  /**
   * Wait for the review of `sha`, then read every open comment on the PR,
   * whichever push it was left on.
   */
  look: (sha: string | undefined) => Promise<{ reviewed: boolean; comments: C[] } | "aborted">;
  /** Triage and fix `comments`, pushing once. Reports the ones left unanswered. */
  fix: (
    round: number,
    sha: string | undefined,
    comments: C[],
  ) => Promise<{ unanswered: C[] } | "dry-run" | "aborted">;
  /** Get CI green, which may push further commits. */
  settleCi: () => Promise<void>;
};

/**
 * Review and fix until the reviewer has nothing open, then get CI green, and
 * start over if CI fixes pushed anything: every push gets reviewed, whoever
 * made it. `maxRounds` caps fix rounds across the whole phase. Looking is not
 * capped, so even a run out of rounds knows what its last push left open.
 *
 * Terminates because only a push causes another pass: fix pushes are capped,
 * and CI pushes only happen while CI is red.
 */
export async function runReview<C>(
  steps: ReviewSteps<C>,
  maxRounds: number,
): Promise<ReviewResult<C>> {
  let round = 0;

  const reviewUntilSettled = async (): Promise<ReviewResult<C>> => {
    for (;;) {
      const sha = steps.head();
      const seen = await steps.look(sha);
      if (seen === "aborted") return { outcome: "aborted", open: [] };

      const { reviewed, comments } = seen;
      const settled: ReviewResult<C> = { outcome: reviewed ? "clean" : "no-review", open: [] };
      if (comments.length === 0) return settled;
      if (round >= maxRounds) return { outcome: "open", open: comments };

      round++;
      const fixed = await steps.fix(round, sha, comments);
      if (fixed === "dry-run" || fixed === "aborted") return { outcome: fixed, open: comments };

      if (steps.head() !== sha) continue;
      return fixed.unanswered.length > 0
        ? { outcome: "open", open: fixed.unanswered }
        : settled;
    }
  };

  for (;;) {
    const result = await reviewUntilSettled();
    if (result.outcome === "dry-run") return result;

    const before = steps.head();
    await steps.settleCi();
    if (result.outcome === "aborted" || steps.head() === before) return result;
  }
}
