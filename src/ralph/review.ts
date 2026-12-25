// ---------------------------------------------------------------------------
// The review phase: wait for the automated reviewer, triage every open comment
// against the parent issue's brief, then work the ones worth acting on one
// fresh agent per fix group, and go again until nothing is open. review-flow.ts
// decides when to stop; this file does the work.
// ---------------------------------------------------------------------------

import { spawnSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import * as github from "../github";
import REVIEW_FIX_PROMPT from "../ralph-review-fix-prompt.md";
import REVIEW_TRIAGE_PROMPT from "../ralph-review-triage-prompt.md";
import { LoadedSkill, loadSkill } from "../skills";
import { Ledger, delay, enforceBudget, formatDuration, note, runTracked } from "./iteration";
import { ReviewOutcome, ReviewResult, runReview } from "./review-flow";
import { Verdict, newlyReplied, parseVerdicts, partitionForResolve } from "./review-gates";

/** How long to wait for the review workflow to queue a run for our head sha. */
const RUN_APPEARS_TIMEOUT_MS = 3 * 60 * 1000;
/** How long to wait for that run to finish once it has appeared. */
const RUN_COMPLETES_TIMEOUT_MS = 30 * 60 * 1000;
/** Gap between polls of the workflow run's state. */
const POLL_INTERVAL_MS = 20_000;
/** Tries at reading the open comments before giving up on the phase. */
const READ_ATTEMPTS = 3;

export type ReviewContext = {
  branch: string;
  pr: { number: number; url: string };
  parentIssue: number;
  /** Workflow file that posts the review, e.g. "claude-code-review.yml". */
  workflow: string;
  /** How many fix rounds to run at most, over the whole phase. */
  maxRounds: number;
  ledger: Ledger;
  /** Run the CI watch/fix loop. Called each time the review settles. */
  settleCi: () => Promise<void>;
  /** Set during a stack walk: scopes triage to the layer whose PR this is. */
  layer?: {
    /** The sub-issue the layer implements, when the loop could tell. */
    subIssue?: number;
    /** Whether a comment was already reported as a lower layer's. Its thread stays open on purpose. */
    isCrossLayer: (commentId: number) => boolean;
    /** Report a comment whose defect belongs to a lower layer, instead of fixing it here. */
    onCrossLayer: (comment: github.PrReviewComment, reason: string) => void;
  };
  /**
   * Stop after triage: print the verdicts, post no replies, change no code.
   * Exercises the judgement half of the loop — the part worth checking before
   * trusting it — without touching the PR.
   */
  dryRun?: boolean;
};

/** Triage left the loop nothing it can act on safely. */
class TriageFailed extends Error {}

/** Shout, because an aborted review leaves real findings unhandled on the PR. */
function abortReview(ledger: Ledger, reason: string): "aborted" {
  const text = `\n✗ review ABORTED: ${reason}\n  Unjudged comments were left open on the PR — nothing was resolved for them.`;
  console.error(text);
  ledger.logger?.logLine(text);
  return "aborted";
}

/**
 * Review and fix until no comment is open and CI is green, re-reviewing after
 * every push, CI fixes included. See `runReview` for the stopping rules.
 */
export async function reviewLoop(
  ctx: ReviewContext,
): Promise<ReviewResult<github.PrReviewComment>> {
  const result = await runReview<github.PrReviewComment>(
    {
      head: () => github.getRemoteHeadSha(ctx.branch),
      look: (sha) => look(ctx, sha),
      fix: (round, sha, comments) => fixRound(ctx, round, sha, comments),
      settleCi: async () => {
        // A dry run changes nothing, so it must not dispatch CI fixes either.
        if (!ctx.dryRun) await ctx.settleCi();
      },
    },
    ctx.maxRounds,
  );

  if (result.outcome === "open") {
    const text = [
      `\n⚠ review: ${result.open.length} comment(s) still OPEN on PR #${ctx.pr.number}. Handle them before merging:`,
      ...result.open.map((c) => `  • ${c.path}:${c.line ?? "?"} ${c.url}`),
    ].join("\n");
    console.error(text);
    ctx.ledger.logger?.logLine(text);
  } else if (result.outcome === "no-review") {
    note(ctx.ledger, "\n⚠ review: no comment is open, but the final commit was never reviewed.");
  }
  return result;
}

/** The run log's closing line for a run that got through its review phase. */
export function describeOutcome(
  result: { outcome: ReviewOutcome; open: unknown[] } | undefined,
): string {
  switch (result?.outcome) {
    case "aborted":
      return "review aborted";
    case "open":
      return `complete, ${result.open.length} review comment(s) open`;
    case "no-review":
      return "complete, final commit not reviewed";
    default:
      return "complete";
  }
}

/** Wait for the review of `sha`, then read every comment still open on the PR. */
async function look(
  ctx: ReviewContext,
  sha: string | undefined,
): Promise<{ reviewed: boolean; comments: github.PrReviewComment[] } | "aborted"> {
  let finished = false;
  if (sha) {
    note(ctx.ledger, `\n──────── review of ${sha.slice(0, 7)} on PR #${ctx.pr.number} ────────`);
    finished = await waitForReviewRun(ctx.ledger, ctx.workflow, sha);
  } else {
    note(ctx.ledger, "review: could not read the branch's head sha on the remote.");
  }

  for (let attempt = 1; ; attempt++) {
    try {
      const reviewed =
        finished && sha !== undefined && github.listReviewsForSha(ctx.pr.number, sha).length > 0;
      const comments = github
        .listOpenReviewComments(ctx.pr.number)
        .filter((c) => !ctx.layer?.isCrossLayer(c.id));
      if (finished && !reviewed) {
        note(ctx.ledger, "review: the workflow finished but left no review on this commit.");
      }
      note(
        ctx.ledger,
        comments.length > 0
          ? `review: ${comments.length} open comment(s).`
          : "review: no open comments.",
      );
      return { reviewed, comments };
    } catch (error) {
      if (attempt >= READ_ATTEMPTS) {
        return abortReview(ctx.ledger, `could not read the PR's comments — ${String(error)}`);
      }
      await delay(POLL_INTERVAL_MS);
    }
  }
}

/** The bodies of the reviews on `sha`: context for triage, never worth failing over. */
function reviewsFor(ctx: ReviewContext, sha: string | undefined): github.PrReview[] {
  if (!sha) return [];
  try {
    return github.listReviewsForSha(ctx.pr.number, sha);
  } catch (error) {
    console.error(`review: could not read the review body — ${String(error)}`);
    return [];
  }
}

/** Triage `comments`, run one agent per fix group on the valid ones, push once. */
async function fixRound(
  ctx: ReviewContext,
  round: number,
  sha: string | undefined,
  comments: github.PrReviewComment[],
): Promise<{ unanswered: github.PrReviewComment[] } | "dry-run" | "aborted"> {
  // Preflight checked these, but they are read again here: their bodies are
  // embedded in the prompts, and a skill edited away mid-run must stop the
  // phase rather than send an agent off with no instructions.
  const triageSkill = loadSkill("review-triage");
  const fixSkill = loadSkill("review-fix");
  if (!triageSkill || !fixSkill) {
    return abortReview(
      ctx.ledger,
      `could not read the ${!triageSkill ? "review-triage" : "review-fix"} skill's SKILL.md.`,
    );
  }

  note(
    ctx.ledger,
    `\n──────── review round ${round} (max ${ctx.maxRounds}): ${comments.length} comment(s) to triage ────────`,
  );

  let verdicts: Map<number, Verdict>;
  try {
    verdicts = await triage(ctx, triageSkill, reviewsFor(ctx, sha), comments);
  } catch (error) {
    if (error instanceof TriageFailed) return abortReview(ctx.ledger, error.message);
    throw error;
  }
  const judged = comments.map((c) => ({ comment: c, verdict: verdicts.get(c.id) }));
  // A defect from a lower layer is reported for a person, its thread left open:
  // fixing it here would put the fix in the wrong PR.
  const isCrossLayer = (x: Judged) => ctx.layer !== undefined && x.verdict?.crossLayer === true;
  const valid = judged.filter((x) => x.verdict?.valid === true && !isCrossLayer(x));
  for (const { comment, verdict } of judged.filter(isCrossLayer)) {
    const reason = verdict?.reason ?? "";
    note(
      ctx.ledger,
      `⚠ review: ${comment.path}:${comment.line ?? "?"} belongs to a lower layer, left open — ${reason}`,
    );
    ctx.layer?.onCrossLayer(comment, reason);
  }

  note(
    ctx.ledger,
    `\nreview: ${valid.length}/${comments.length} comment(s) judged worth acting on.`,
  );
  // A dry run is being read for its judgement, so show the dismissals too —
  // triage waving away a real defect is the failure mode worth catching.
  for (const { comment, verdict } of ctx.dryRun ? judged : valid) {
    const mark = verdict?.valid ? "FIX " : "SKIP";
    const group = verdict?.valid && verdict.group ? ` [${verdict.group}]` : "";
    note(
      ctx.ledger,
      `  ${ctx.dryRun ? `${mark} ` : "• "}${comment.path}:${comment.line ?? "?"}${group} — ${verdict?.reason ?? ""}`,
    );
    if (ctx.dryRun) note(ctx.ledger, `       ${comment.url}`);
  }

  if (ctx.dryRun) {
    note(
      ctx.ledger,
      "\n✓ review (dry run): triage only — no replies posted, no code changed.",
    );
    return "dry-run";
  }

  // The review-triage skill replies to a dismissal and resolves it itself, so
  // this is a backstop for the thread it could not close — resolving an
  // already-resolved thread is a no-op. It runs before any fix, so a later
  // round never re-triages a comment we have already answered.
  resolveThreads(
    ctx.ledger,
    judged.filter((x) => x.verdict?.valid === false && !isCrossLayer(x)).map((x) => x.comment),
  );

  if (valid.length === 0) {
    note(
      ctx.ledger,
      "\n✓ review: no comment needs a change on this PR.",
    );
    return { unanswered: [] };
  }

  // Comments triage judged to need the same change share one session: one
  // context read, one build, one test run, rather than one per comment.
  const groups = groupFixes(valid);
  if (groups.length < valid.length) {
    note(
      ctx.ledger,
      `review: ${valid.length} comment(s) grouped into ${groups.length} fix session(s).`,
    );
  }

  const unaddressed: github.PrReviewComment[] = [];
  for (const [i, group] of groups.entries()) {
    const first = group[0]!.comment;
    const more = group.length > 1 ? ` (+${group.length - 1} more)` : "";
    note(
      ctx.ledger,
      `\n──────── review fix ${i + 1}/${groups.length}: ${first.path}:${first.line ?? "?"}${more} ────────`,
    );

    const prompt = REVIEW_FIX_PROMPT.replaceAll("{{PR_NUMBER}}", String(ctx.pr.number))
      .replaceAll("{{BRANCH}}", ctx.branch)
      .replaceAll("{{PARENT_ISSUE}}", String(ctx.parentIssue))
      .replaceAll("{{COMMENT_IDS}}", group.map((x) => x.comment.id).join(", "))
      .replaceAll("{{COUNT}}", String(group.length))
      .replaceAll("{{INDEX}}", String(i + 1))
      .replaceAll("{{TOTAL}}", String(groups.length))
      .replaceAll("{{COMMENTS}}", renderFixComments(ctx.pr.number, group))
      .replaceAll("{{SKILL_DIR}}", fixSkill.dir)
      .replaceAll("{{SKILL_BODY}}", fixSkill.body);

    const ids = group.map((x) => x.comment.id);
    const before = headSha();
    const repliesBefore = safeReplyIds(ctx.pr.number);
    await runTracked(`review fix ${round}.${i + 1}`, prompt, ctx.ledger);
    enforceBudget(ctx.ledger);

    // Resolve only on evidence the agent dealt with a thread: a commit landed
    // (one fix group, one commit), or it replied on that thread. An agent
    // that refused, crashed, or did nothing leaves its threads open — closing
    // them would bury real findings unaddressed.
    const committed = headSha() !== before;
    const repliesAfter = safeReplyIds(ctx.pr.number);
    const replied =
      repliesBefore && repliesAfter
        ? newlyReplied(repliesBefore, repliesAfter, ids)
        : new Set<number>();
    const { resolve, leaveOpen } = partitionForResolve(
      group.map((x) => x.comment),
      committed,
      replied,
    );

    if (!committed) {
      note(ctx.ledger, `review: comment(s) ${ids.join(", ")} produced no commit.`);
    }
    resolveThreads(ctx.ledger, resolve);
    for (const comment of leaveOpen) {
      unaddressed.push(comment);
      note(
        ctx.ledger,
        `⚠ review: no commit and no reply for ${comment.path}:${comment.line ?? "?"} (comment ${comment.id}) — leaving its thread open. ${comment.url}`,
      );
    }
  }

  // One push per round, not per comment: each push retriggers both CI and the
  // review workflow, and a round's fixes only make sense reviewed together.
  pushBranch(ctx.ledger, ctx.branch);
  return { unanswered: unaddressed };
}

type Judged = { comment: github.PrReviewComment; verdict: Verdict | undefined };

/**
 * Split the valid comments into fix groups, one fix session each. Comments
 * sharing a triage `group` label land together; an unlabelled comment is a
 * group of one. Groups keep the order of their first comment.
 */
function groupFixes(valid: Judged[]): Judged[][] {
  const groups: Judged[][] = [];
  const byLabel = new Map<string, Judged[]>();

  for (const item of valid) {
    const label = item.verdict?.group;
    const existing = label !== undefined ? byLabel.get(label) : undefined;
    if (existing) {
      existing.push(item);
      continue;
    }
    const group = [item];
    groups.push(group);
    if (label !== undefined) byLabel.set(label, group);
  }

  return groups;
}

/**
 * The fix prompt's per-comment section: each comment's location, body, triage
 * brief, and the exact commands to reply on and resolve its thread — so a
 * grouped session cannot answer one thread and forget the rest.
 */
function renderFixComments(pr: number, group: Judged[]): string {
  return group
    .map(({ comment, verdict }, i) => {
      const location =
        comment.line !== null ? ` line ${comment.line}` : " (line no longer in the diff)";
      const resolve = `gh api graphql -f query='mutation($id:ID!){ resolveReviewThread(input:{threadId:$id}){ thread{ isResolved } } }' -F id=${comment.threadId}`;

      return [
        `### Comment ${i + 1} of ${group.length}`,
        "",
        `- **id**: ${comment.id}`,
        `- **location**: \`${comment.path}\`${location}`,
        `- **link**: ${comment.url}`,
        "",
        "```",
        comment.body,
        "```",
        "",
        "Triage's brief:",
        "",
        `> ${verdict?.reason ?? ""}`,
        "",
        "Reply, then resolve:",
        "",
        "```bash",
        `gh api repos/{owner}/{repo}/pulls/${pr}/comments/${comment.id}/replies -f body='<what changed, and the commit sha>'`,
        resolve,
        "```",
      ].join("\n");
    })
    .join("\n\n");
}

/** Current commit on the working branch, used to tell whether an agent committed. */
function headSha(): string {
  const result = spawnSync("git", ["rev-parse", "HEAD"], {
    encoding: "utf-8",
    stdio: "pipe",
  });
  return result.status === 0 ? result.stdout.trim() : "";
}

/**
 * Mark each comment's thread resolved. Best-effort: a thread we cannot resolve
 * is a tidiness problem, never a reason to stop the loop.
 */
function resolveThreads(ledger: Ledger, comments: github.PrReviewComment[]) {
  for (const comment of comments) {
    try {
      github.resolveReviewThread(comment.threadId);
      note(ledger, `review: resolved thread for ${comment.path}:${comment.line ?? "?"}.`);
    } catch (error) {
      console.error(
        `review: could not resolve thread for comment ${comment.id} — ${String(error)}`,
      );
    }
  }
}

/** Reply ids per thread, or undefined when GitHub could not be read. */
function safeReplyIds(pr: number): Map<number, number[]> | undefined {
  try {
    return github.listReplyIds(pr);
  } catch (error) {
    console.error(`review: could not read thread replies — ${String(error)}`);
    return undefined;
  }
}

/**
 * Triage the whole review. The judgement belongs to the `review-triage` skill —
 * what counts as valid, what gets a reply, what gets resolved — whose body the
 * loop embeds in the prompt alongside the comments to judge. The one thing the
 * loop adds is the verdicts file: an agent's prose is not a parseable contract,
 * but a file it was told to write is.
 *
 * Failure handling, since a verdict decides whether a finding is acted on:
 * - no file, unparseable, or no `verdicts` array → `TriageFailed`; the caller
 *   aborts the phase rather than guessing at every comment;
 * - some comments left without a verdict → one more triage iteration over just
 *   those; if any are still missing after it, `TriageFailed`.
 */
async function triage(
  ctx: ReviewContext,
  skill: LoadedSkill,
  reviews: github.PrReview[],
  comments: github.PrReviewComment[],
): Promise<Map<number, Verdict>> {
  const first = await triageOnce(ctx, skill, reviews, comments, "review triage");
  if (first.missing.length === 0) return first.verdicts;

  const missing = comments.filter((c) => first.missing.includes(c.id));
  note(
    ctx.ledger,
    `review: triage left ${missing.length} comment(s) without a verdict (${first.missing.join(", ")}) — re-triaging just those once.`,
  );
  const retry = await triageOnce(ctx, skill, reviews, missing, "review triage (retry)");
  if (retry.missing.length > 0) {
    throw new TriageFailed(
      `triage still gave no verdict for comment(s) ${retry.missing.join(", ")} after a retry.`,
    );
  }
  for (const [id, verdict] of retry.verdicts) first.verdicts.set(id, verdict);
  return first.verdicts;
}

/** The triage prompt's extra section for a stack walk, or "" for a single PR. */
function layerScope(ctx: ReviewContext): string {
  if (!ctx.layer) return "";
  const { subIssue } = ctx.layer;
  const scope =
    subIssue !== undefined
      ? `This PR implements sub-issue #${subIssue}. Judge its comments against that sub-issue's own brief, with the parent issue as context rather than scope. Do not dismiss a genuine gap in what #${subIssue} was meant to deliver because a later sub-issue touches it: that one is a different PR.\n\n`
      : "";
  return `
## This PR is one layer of a stack

Parent issue #${ctx.parentIssue} is delivered as a stack of PRs, one sub-issue each, and this PR's diff is one layer of it. ${scope}When a comment points at a real defect whose root cause is in code a *lower* layer added, set \`"crossLayer": true\` on its verdict alongside \`"valid": true\`. Say so in your reply and leave the thread open. The loop reports it to a person instead of fixing it here.
`;
}

/** One triage iteration over `comments`, read back through its verdicts file. */
async function triageOnce(
  ctx: ReviewContext,
  skill: LoadedSkill,
  reviews: github.PrReview[],
  comments: github.PrReviewComment[],
  label: string,
): Promise<{ verdicts: Map<number, Verdict>; missing: number[] }> {
  const verdictsPath = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), "ralph-review-")),
    "verdicts.json",
  );

  const payload = comments.map((c) => ({
    commentId: c.id,
    path: c.path,
    line: c.line,
    body: c.body,
  }));

  const prompt = REVIEW_TRIAGE_PROMPT.replaceAll("{{PR_NUMBER}}", String(ctx.pr.number))
    .replaceAll("{{BRANCH}}", ctx.branch)
    .replaceAll("{{PARENT_ISSUE}}", String(ctx.parentIssue))
    .replaceAll(
      "{{REVIEW_BODY}}",
      reviews
        .map((r) => r.body.trim())
        .filter(Boolean)
        .join("\n\n---\n\n") || "(no review body)",
    )
    .replaceAll("{{COMMENTS_JSON}}", JSON.stringify(payload, null, 2))
    .replaceAll("{{VERDICTS_PATH}}", verdictsPath)
    .replaceAll(
      "{{MODE_BANNER}}",
      ctx.dryRun
        ? "\n**DRY RUN.** Write the verdicts file and nothing else. Do not post any reply to GitHub and do not resolve any thread — skip those steps of the instructions entirely. Judge exactly as you otherwise would; only the posting is suppressed.\n"
        : "",
    )
    .replaceAll("{{LAYER_SCOPE}}", layerScope(ctx))
    .replaceAll("{{SKILL_DIR}}", skill.dir)
    // Last, so text inside the skill body is never mistaken for a placeholder.
    .replaceAll("{{SKILL_BODY}}", skill.body);

  note(ctx.ledger, `\n──────── ${label} ────────`);
  // Triage changes no code, so leftovers in the tree are not its business.
  await runTracked(label, prompt, ctx.ledger, { dirtyTreeNote: false });
  enforceBudget(ctx.ledger);

  let raw: string | undefined;
  try {
    raw = fs.readFileSync(verdictsPath, "utf-8");
  } catch {
    raw = undefined;
  }

  const parsed = parseVerdicts(
    raw,
    comments.map((c) => c.id),
  );
  if (!parsed.ok) {
    throw new TriageFailed(`${parsed.error} (${verdictsPath}).`);
  }
  return { verdicts: parsed.verdicts, missing: parsed.missing };
}

/**
 * Wait for the review workflow's run against `sha` to finish. False means this
 * commit gets no review: no run ever appeared (the repo has no such workflow,
 * or it does not trigger on this push), or it never finished.
 */
async function waitForReviewRun(
  ledger: Ledger,
  workflow: string,
  sha: string,
): Promise<boolean> {
  const short = sha.slice(0, 7);
  note(ledger, `review: waiting for ${workflow} on ${short}…`);

  const start = Date.now();
  let appeared = false;

  for (;;) {
    const run = github.getWorkflowRunForSha(workflow, sha);

    if (run.status === "completed") {
      note(
        ledger,
        `review: ${workflow} finished on ${short} (${run.conclusion}) after ${formatDuration(Date.now() - start)}.`,
      );
      // A failed review run may still have posted its review before dying, so
      // press on and let the caller find out whether a review actually exists.
      return true;
    }

    if (run.status === "running" && !appeared) {
      appeared = true;
      note(ledger, `review: ${workflow} is running on ${short}.`);
    }

    const elapsed = Date.now() - start;
    const timeout = appeared ? RUN_COMPLETES_TIMEOUT_MS : RUN_APPEARS_TIMEOUT_MS;
    if (elapsed > timeout) {
      console.error(
        appeared
          ? `review: ${workflow} still running after ${formatDuration(elapsed)} — carrying on without it.`
          : `review: no ${workflow} run appeared for ${short} within ${formatDuration(elapsed)} — carrying on without it.`,
      );
      return false;
    }

    await delay(POLL_INTERVAL_MS);
  }
}

/** Push the branch, unless every fix agent talked itself out of a commit. */
function pushBranch(ledger: Ledger, branch: string) {
  const ahead = spawnSync(
    "git",
    ["rev-list", "--count", `origin/${branch}..${branch}`],
    { encoding: "utf-8", stdio: "pipe" },
  );

  if (ahead.status === 0 && Number(ahead.stdout.trim()) === 0) {
    note(ledger, "review: nothing was committed this round.");
    return;
  }

  const result = spawnSync("git", ["push", "origin", branch], { stdio: "inherit" });
  if (result.status !== 0) {
    console.error(`review: failed to push branch "${branch}".`);
    process.exit(1);
  }
}
