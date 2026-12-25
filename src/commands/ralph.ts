import { spawnSync } from "child_process";
import { existsSync, readFileSync, realpathSync, rmSync } from "fs";
import { NAMER_MODEL, REVIEW_SKILLS, SLICE_MODEL } from "../config";
import * as github from "../github";
import { watchAndFixCi } from "../ralph/ci";
import {
  buildSummaryTable,
  Ledger,
  enforceBudget,
  killActiveIteration,
  note,
  printSummary,
  runTracked,
} from "../ralph/iteration";
import { confirmCompletion } from "../ralph/completion";
import {
  addWorktree,
  copyIncludedFiles,
  existingWorktreeBranch,
  mainCheckout,
  matchingDir,
  removeWorktree,
  worktreeNote,
  worktreePath,
} from "../ralph/linked-worktree";
import { pushAndOpenPr } from "../ralph/pr";
import { RunLogger, runLogPath } from "../ralph/log";
import { describeOutcome, reviewLoop } from "../ralph/review";
import { loadStackState, saveStackState, stackStatePath } from "../ralph/stack-state";
import {
  Layer,
  StackState,
  buildStack,
  describeWalk,
  formatLayers,
  layerBranch,
  layerPrBody,
  reviewWorkflowGap,
  walkStack,
} from "../ralph/stack";
import RALPH_PROMPT from "../ralph-prompt.md";
import RALPH_STACKED_PROMPT from "../ralph-stacked-prompt.md";
import { requireSkills } from "../skills";
import packageJson from "../../package.json";

type RalphOptions = {
  maxIterations: string;
  ciMaxIterations: string;
  ci: boolean;
  review: boolean;
  reviewMaxRounds: string;
  reviewWorkflow: string;
  branch?: string;
  budget?: string;
  stacked?: boolean;
  worktree?: boolean;
};

export async function ralph(issueArg: string, opts: RalphOptions) {
  const issue = Number(issueArg);
  if (!Number.isInteger(issue) || issue <= 0) {
    console.error(`Error: <issue> must be a positive integer, got "${issueArg}".`);
    process.exit(1);
  }

  const maxIterations = positiveInt(opts.maxIterations, "--max-iterations");
  const ciMaxIterations = positiveInt(opts.ciMaxIterations, "--ci-max-iterations");
  const reviewMaxRounds = positiveInt(opts.reviewMaxRounds, "--review-max-rounds");

  let budget: number | undefined;
  if (opts.budget !== undefined) {
    budget = Number(opts.budget);
    if (!Number.isFinite(budget) || budget <= 0) {
      console.error(`Error: --budget must be a positive number, got "${opts.budget}".`);
      process.exit(1);
    }
  }

  const reviewEnabled = opts.ci && opts.review;
  const stateFile = stackStatePath(process.cwd(), issue);
  const resumed = stateFile ? unfinishedStack(stateFile, opts) : undefined;
  await ralphPreflight(issue, reviewEnabled, opts.worktree === true, resumed !== undefined);

  if (opts.stacked) stackedPreflight(reviewEnabled ? opts.reviewWorkflow : undefined);

  // Before entering a worktree: its directory is named after the issue, not the repo.
  const logPath = runLogPath(opts.worktree ? mainCheckout(process.cwd()) : process.cwd(), issue);

  // Stacked, `branch` is the stem the layer branches are numbered off.
  let branch: string;
  let worktree: Worktree | undefined;
  if (opts.worktree) {
    ({ branch, worktree } = await enterWorktree(
      issue,
      opts.branch,
      reviewEnabled,
      opts.stacked === true,
      resumed,
    ));
  } else {
    branch = resumed?.stem ?? opts.branch ?? (await nameBranch(issue));
    if (resumed) requireSameCheckout(resumed, checkoutRoot());
    else if (opts.stacked) requireFreshStem(branch);
    else checkoutBranch(branch);
  }

  console.log(
    `\nralph: parent issue #${issue} on ${opts.stacked ? "a stack named" : "branch"} "${branch}" (max ${maxIterations} iterations${
      budget !== undefined ? `, budget $${budget}` : ""
    })`,
  );
  console.log(
    "Billing: under a Pro/Max subscription this draws down rate limits (no per-token bill).\n" +
      "If ANTHROPIC_API_KEY is set it wins and bills per-token — use --budget to cap that path.\n",
  );

  const logger = new RunLogger(logPath);
  logger.writeHeader({
    repoPath: process.cwd(),
    branch,
    parentIssue: issue,
    cliVersion: packageJson.version,
    model: SLICE_MODEL,
    flags: formatFlags(opts),
  });

  const ledger: Ledger = { totalCost: 0, budget, stats: [], logger };
  writeFooterOnAnyExit(ledger, logger);

  try {
    if (opts.stacked && stateFile) {
      if (resumed) note(ledger, `Resuming the unfinished stack: ${resumed.layers.length} layer(s) built.`);
      const state = resumed ?? { issue, stem: branch, dir: checkoutRoot(), layers: [], built: false };
      const { outcome, finished } = await runStacked(state, stateFile, maxIterations, ledger, {
        promptPrefix: worktree ? worktreeNote(worktree.dir) : "",
        ci: opts.ci,
        ciMaxIterations,
        review: opts.review,
        reviewMaxRounds,
        reviewWorkflow: opts.reviewWorkflow,
      });
      if (!finished) console.error(`\nStopping: ${outcome}.`);
      printSummary(ledger);
      console.log(`\noutcome: ${outcome}`);
      logger.writeFooter(buildSummaryTable(ledger), outcome);
      if (!finished) process.exit(1);
      if (worktree) leaveWorktree(worktree, `${branch}-*`);
      return;
    }

    for (let i = 1; i <= maxIterations; i++) {
      console.log(`\n──────── iteration ${i}/${maxIterations} ────────`);

      const prompt =
        (worktree ? worktreeNote(worktree.dir) : "") +
        RALPH_PROMPT.replaceAll("{{PARENT_ISSUE}}", String(issue));
      const { completed } = await runTracked(`iteration ${i}`, prompt, ledger);

      if (completed && confirmCompletion(issue, ledger)) {
        console.log(
          `\n✓ ralph complete — no open sub-issues remain (total $${ledger.totalCost.toFixed(4)}).`,
        );
        const pr = await pushAndOpenPr(branch, issue, ledger);
        if (!pr) {
          console.error("\nStopping: could not push the branch or open its PR.");
          printSummary(ledger);
          logger.writeFooter(buildSummaryTable(ledger), "pr failed");
          process.exit(1);
        }
        let outcome = "complete";
        if (opts.ci) {
          const review = await postRalph(branch, pr, issue, ledger, {
            ciMaxIterations,
            review: opts.review,
            reviewMaxRounds,
            reviewWorkflow: opts.reviewWorkflow,
          });
          outcome = describeOutcome(review);
          if (review?.outcome === "aborted") {
            printSummary(ledger);
            logger.writeFooter(buildSummaryTable(ledger), outcome);
            process.exit(1);
          }
        }
        printSummary(ledger);
        console.log(`\noutcome: ${outcome}`);
        logger.writeFooter(buildSummaryTable(ledger), outcome);
        if (worktree) leaveWorktree(worktree, branch);
        return;
      }

      enforceBudget(ledger);
    }

    console.error(
      `\nStopping: hit max iterations (${maxIterations}) without completion signal.`,
    );
    printSummary(ledger);
    logger.writeFooter(buildSummaryTable(ledger), "max iterations");
    process.exit(1);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`\nUnexpected error: ${message}`);
    printSummary(ledger);
    logger.writeFooter(buildSummaryTable(ledger), "error");
    process.exit(1);
  }
}

/**
 * Make sure the run log always gets an outcome. Ctrl+C or a closed terminal
 * stops the running session and writes "interrupted"; any other exit that
 * skipped its footer writes one naming the exit code.
 */
function writeFooterOnAnyExit(ledger: Ledger, logger: RunLogger) {
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, () => {
      // A closed terminal leaves seconds to live: too few to rebase safely.
      if (signal === "SIGHUP") publishStackOnExit = undefined;
      killActiveIteration();
      console.error(`\nStopping: received ${signal}.`);
      printSummary(ledger);
      logger.writeFooter(buildSummaryTable(ledger), `interrupted (${signal})`);
      process.exit(130);
    });
  }
  process.on("exit", (code) => {
    logger.writeFooter(buildSummaryTable(ledger), `exited (code ${code})`);
  });
}

/** Render the run's options as a flags line for the log header. */
function formatFlags(opts: RalphOptions): string {
  return [
    `--max-iterations ${opts.maxIterations}`,
    `--ci-max-iterations ${opts.ciMaxIterations}`,
    opts.ci ? "--ci" : "--no-ci",
    opts.review ? "--review" : "--no-review",
    `--review-max-rounds ${opts.reviewMaxRounds}`,
    `--review-workflow ${opts.reviewWorkflow}`,
    opts.budget !== undefined ? `--budget ${opts.budget}` : undefined,
    opts.stacked ? "--stacked" : undefined,
    opts.worktree ? "--worktree" : undefined,
  ]
    .filter((f): f is string => f !== undefined)
    .join(" ");
}

/** Parse a count option, exiting with a labelled error when it is not a positive integer. */
function positiveInt(raw: string, flag: string): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    console.error(`Error: ${flag} must be a positive integer, got "${raw}".`);
    process.exit(1);
  }
  return n;
}

/**
 * Deterministic preflight. Fails fast via console.error + exit(1).
 *
 * `reviewEnabled` brings the review phase's skills forward into this check: that
 * phase is hours away behind the slices and CI, and a missing skill should cost
 * nothing rather than surface once the work is already done.
 *
 * `worktree` skips the clean-tree check: the run never touches this checkout.
 * `resuming` a stack allows no open sub-issues: they may all have been built.
 */
async function ralphPreflight(
  issue: number,
  reviewEnabled: boolean,
  worktree: boolean,
  resuming: boolean,
) {
  // 1. Inside a git repo.
  if (
    spawnSync("git", ["rev-parse", "--is-inside-work-tree"], { stdio: "pipe" })
      .status !== 0
  ) {
    console.error("Error: not inside a git repository.");
    process.exit(1);
  }

  // 2. gh authed (reuses the shared helper; prompts to log in if needed).
  await github.ensureAuth();

  // 3. claude binary present.
  if (
    spawnSync("claude", ["--version"], { stdio: "pipe", shell: true }).status !==
    0
  ) {
    console.error(
      "Error: `claude` CLI not found. Install Claude Code and ensure `claude` is on PATH.",
    );
    process.exit(1);
  }

  // 3b. Skills the review phase will delegate to, checked now rather than then.
  if (reviewEnabled) requireSkills([...REVIEW_SKILLS], "the post-ralph review phase");

  // 4. Clean working tree (hard abort — no bypass in v1).
  const porcelain = spawnSync("git", ["status", "--porcelain"], {
    encoding: "utf-8",
  });
  if (!worktree && porcelain.stdout.trim() !== "") {
    console.error(
      "Error: working tree is not clean. Commit or stash your changes before running ralph.",
    );
    process.exit(1);
  }

  // 5. Parent issue exists and has open sub-issues.
  let subIssues: { state: string }[];
  try {
    subIssues = github.listSubIssues(issue);
  } catch {
    console.error(
      `Error: issue #${issue} not found, or it has no sub-issues. Nothing to do.`,
    );
    process.exit(1);
  }

  const open = subIssues.filter((s) => s.state === "open");
  if (open.length === 0 && !resuming) {
    console.error(
      `Nothing to do: issue #${issue} has no open sub-issues.`,
    );
    process.exit(1);
  }

  console.log(`Found ${open.length} open sub-issue(s) under #${issue}.`);
}

/** One-shot Haiku call that names a feat/<kebab> branch. Falls back to a slug. */
async function nameBranch(issue: number): Promise<string> {
  const title = github.getIssueTitle(issue);

  const namerPrompt =
    "Suggest a git branch name for this GitHub issue. " +
    "Respond with ONLY the branch name and nothing else. " +
    "Format must be feat/<kebab-case>, at most about four words. " +
    `Issue title: "${title}"`;

  const result = spawnSync("claude", ["-p", "--model", NAMER_MODEL], {
    input: namerPrompt,
    encoding: "utf-8",
    shell: true,
  });

  const candidate = (result.stdout ?? "").trim().split(/\r?\n/)[0]?.trim() ?? "";

  if (/^feat\/[a-z0-9-]+$/.test(candidate)) {
    return candidate;
  }

  return fallbackBranch(title, issue);
}

/** Deterministic branch name when the namer output is unusable. */
function fallbackBranch(title: string, issue: number): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .split("-")
    .slice(0, 4)
    .join("-");

  return slug ? `feat/${slug}` : `feat/issue-${issue}`;
}

/** What `--stacked` needs, checked before anything is spent. */
function stackedPreflight(reviewWorkflow: string | undefined) {
  if (!github.hasGhStackExtension()) {
    console.error(
      "Error: --stacked needs the gh-stack extension. Run `gh extension install github/gh-stack`.",
    );
    process.exit(1);
  }

  if (reviewWorkflow === undefined) return;
  const path = `.github/workflows/${reviewWorkflow}`;
  let gap: string | undefined;
  try {
    gap = reviewWorkflowGap(readFileSync(path, "utf-8"));
  } catch {
    gap = "it could not be read, so its handling of draft PRs is unknown";
  }
  if (gap) console.warn(`Warning: ${path}: ${gap}.`);
}

/** The stack an earlier run of this issue left unfinished. Exits when this run does not fit it. */
function unfinishedStack(file: string, opts: RalphOptions): StackState | undefined {
  try {
    const state = loadStackState(file);
    if (!state) return undefined;
    const startOver = `To start over instead, delete ${file}.`;
    if (!opts.stacked) {
      throw new Error(`issue #${state.issue} has an unfinished stacked run. Pass --stacked to resume it. ${startOver}`);
    }
    if (opts.branch !== undefined && opts.branch !== state.stem) {
      throw new Error(`the unfinished stack is named "${state.stem}", not "${opts.branch}". Drop --branch to resume it. ${startOver}`);
    }
    if (!existsSync(state.dir)) {
      throw new Error(`the unfinished stack was built in ${state.dir}, which is gone. ${startOver}`);
    }
    return state;
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

/** Exit unless a stack is resumed in the checkout it was built in: gh-stack tracks it there. */
function requireSameCheckout(state: StackState, dir: string) {
  if (existsSync(dir) && realpathSync.native(dir) === realpathSync.native(state.dir)) return;
  console.error(
    `Error: the unfinished stack was built in ${state.dir}. Resume it the way it was started: from that checkout, or with --worktree if it used one.`,
  );
  process.exit(1);
}

/** Root of the checkout the process is in. */
function checkoutRoot(): string {
  return realpathSync.native(git("rev-parse", "--show-toplevel"));
}

/** Exit if any layer branch already uses this stem, here or on the remote. */
function requireFreshStem(stem: string) {
  assertBranchName(stem);
  const pattern = `refs/heads/${stem}-[0-9][0-9]`;
  const taken = [
    git("for-each-ref", "--format=%(refname)", pattern),
    git("ls-remote", "origin", pattern),
  ].some((refs) => refs !== "");
  if (!taken) return;
  console.error(
    `Error: branches named "${stem}-NN" already exist. Pass a different --branch, or delete the old stack.`,
  );
  process.exit(1);
}

/** A run's dedicated worktree, and the directory the run was started from. */
type Worktree = { dir: string; startedFrom: string };

/**
 * Create the parent issue's worktree, or reuse the one an earlier run left, and
 * move this process into it. Everything downstream (git, gh, claude, skill
 * lookup) works from `process.cwd()`, so that move is all the isolation needs.
 */
async function enterWorktree(
  issue: number,
  requestedBranch: string | undefined,
  reviewEnabled: boolean,
  stacked: boolean,
  resumed: StackState | undefined,
): Promise<{ branch: string; worktree: Worktree }> {
  const startedFrom = process.cwd();
  try {
    const dir = worktreePath(startedFrom, issue);
    if (resumed) requireSameCheckout(resumed, dir);
    const existing = existingWorktreeBranch(startedFrom, dir);
    if (existing && stacked && !resumed) {
      throw new Error(
        `an earlier run that was not stacked left a worktree at ${dir}. Remove it with \`git worktree remove\` once you are done with it.`,
      );
    }
    if (existing && !resumed && requestedBranch && existing !== requestedBranch) {
      throw new Error(
        `the worktree at ${dir} is on "${existing}", not "${requestedBranch}". Drop --branch to resume it, or remove it with \`git worktree remove\`.`,
      );
    }

    const branch = resumed?.stem ?? existing ?? requestedBranch ?? (await nameBranch(issue));
    if (!existing) {
      if (stacked) requireFreshStem(branch);
      else assertBranchName(branch);
      addWorktree(startedFrom, dir, stacked ? layerBranch(branch, 1) : branch);
    }
    console.log(
      `${existing ? "Reusing" : "Created"} worktree ${dir} (removed when the run completes, kept if it stops early).`,
    );

    const copied = copyIncludedFiles(startedFrom, dir);
    if (copied.length > 0) {
      console.log(`Copied ${copied.length} file(s) matched by .worktreeinclude.`);
    }

    process.chdir(matchingDir(startedFrom, dir));
    // Again, from here: preflight may have found skills that are not committed.
    if (reviewEnabled) {
      requireSkills(
        [...REVIEW_SKILLS],
        `the post-ralph review phase, run from the worktree (commit the skills or list them in .worktreeinclude),`,
      );
    }
    return { branch, worktree: { dir, startedFrom } };
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

/** Remove a completed run's worktree. Failing to is worth a warning, not a failed run. */
function leaveWorktree(worktree: Worktree, branch: string) {
  try {
    // Windows cannot delete a directory a process is sitting in.
    process.chdir(worktree.startedFrom);
    removeWorktree(worktree.startedFrom, worktree.dir);
    console.log(`\nRemoved worktree ${worktree.dir} (branch "${branch}" kept).`);
  } catch (err) {
    console.error(
      `\nWarning: could not remove worktree ${worktree.dir}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/** Exit unless the branch is feat/<kebab-case>. */
function assertBranchName(branch: string) {
  if (!/^feat\/[a-z0-9-]+$/.test(branch)) {
    console.error(
      `Error: branch "${branch}" must match feat/<kebab-case>.`,
    );
    process.exit(1);
  }
}

/** Create the branch, or check it out if it already exists (handles re-runs). */
function checkoutBranch(branch: string) {
  assertBranchName(branch);

  const exists =
    spawnSync("git", ["rev-parse", "--verify", branch], { stdio: "pipe" })
      .status === 0;

  const args = exists ? ["checkout", branch] : ["checkout", "-b", branch];
  const result = spawnSync("git", args, { stdio: "inherit" });
  if (result.status !== 0) {
    console.error(`Error: failed to checkout branch "${branch}".`);
    process.exit(1);
  }
}

/**
 * Everything that happens once the slices are done and the PR is open: work the
 * automated review's comments until none are open, then get CI green. Review
 * goes first because its fixes change the code and so invalidate any earlier CI
 * result; CI fixes that push are reviewed in turn. Both phases spend against the same
 * ledger, so `--budget` still bounds the run as a whole.
 */
async function postRalph(
  branch: string,
  pr: { number: number; url: string },
  issue: number,
  ledger: Ledger,
  opts: {
    ciMaxIterations: number;
    review: boolean;
    reviewMaxRounds: number;
    reviewWorkflow: string;
  },
  /** The stack layer this PR is, during a stack walk. */
  layer?: Layer,
): Promise<Awaited<ReturnType<typeof reviewLoop>> | undefined> {
  console.log(`\n──────── post-ralph: PR #${pr.number} ────────`);
  console.log(pr.url);

  const settleCi = async () => {
    const ci = await watchAndFixCi(
      branch,
      pr.number,
      opts.ciMaxIterations,
      ledger,
      opts.reviewWorkflow,
    );
    if (layer) layer.ciRan = ci === "green";
  };

  if (!opts.review) {
    await settleCi();
    return undefined;
  }

  return reviewLoop({
    branch,
    pr,
    parentIssue: issue,
    workflow: opts.reviewWorkflow,
    maxRounds: opts.reviewMaxRounds,
    ledger,
    // The review loop settles CI itself, and reviews whatever CI fixes push.
    settleCi,
    layer: layer && {
      subIssue: layer.subIssue,
      isCrossLayer: (id) => layer.crossLayerComments.some((c) => c.id === id),
      onCrossLayer: ({ id, path, line, url }, reason) =>
        layer.crossLayerComments.push({ id, path, line, url, reason }),
    },
  });
}

/** Run git, throwing on failure, and return its trimmed output. */
function git(...args: string[]): string {
  const result = spawnSync("git", args, { encoding: "utf-8", stdio: "pipe" });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr?.trim() ?? ""}`);
  }
  return result.stdout.trim();
}

/** Sent on the way out of a walk that stopped early. Cleared once there is nothing to send. */
let publishStackOnExit: (() => void) | undefined;

/**
 * The `--stacked` run: build one draft PR per sub-issue, then run post-ralph on
 * each, bottom-up. Carries on from `state` when an earlier run left one.
 * Returns the run's outcome and whether it finished; anything unexpected throws.
 */
async function runStacked(
  state: StackState,
  stateFile: string,
  maxIterations: number,
  ledger: Ledger,
  opts: {
    promptPrefix: string;
    ci: boolean;
    ciMaxIterations: number;
    review: boolean;
    reviewMaxRounds: number;
    reviewWorkflow: string;
  },
): Promise<{ outcome: string; finished: boolean }> {
  const { issue, layers } = state;
  let finished = false;
  // Hooked into the summary so every way out of the run reports the stack.
  ledger.summaryExtra = () =>
    [
      layers.length > 0 ? formatLayers(layers) : "",
      finished ? "" : "Re-run the same command to carry on from here.",
    ]
      .filter(Boolean)
      .join("\n");
  const finish = (outcome: string) => {
    finished = true;
    rmSync(stateFile, { force: true });
    return { outcome, finished };
  };

  const save = () => saveStackState(stateFile, state);
  const checkout = (branch: string) => {
    git("checkout", branch);
  };

  if (!state.built) {
    const base = github.getDefaultBranch();
    const prompt = (opts.promptPrefix + RALPH_PROMPT + RALPH_STACKED_PROMPT).replaceAll(
      "{{PARENT_ISSUE}}",
      String(issue),
    );
    save();

    const built = await buildStack(state, maxIterations, {
      save,
      checkout,
      openSubIssues: () =>
        github
          .listSubIssues(issue)
          .filter((s) => s.state === "open")
          .map((s) => s.number),
      enterLayer: (branch, layer, resumed) => {
        note(ledger, `\n──────── layer ${layer}: ${branch}${resumed ? " (resumed)" : ""} ────────`);
        // A worktree run starts on its first layer.
        const exists =
          git("branch", "--show-current") === branch || (resumed && branchExists(branch));
        if (exists) checkout(branch);
        if (layer > 1) {
          if (!exists) github.stackAddLayer(branch);
          return;
        }
        // Branch from HEAD, as a single-PR run does; gh-stack alone would branch
        // from the local default branch.
        if (!exists) git("checkout", "-b", branch);
        if (!resumed || !github.inStack()) github.stackInit(base, branch);
      },
      head: () => git("rev-parse", "HEAD"),
      runSlice: async (layer) => {
        await runTracked(`layer ${layer}`, prompt, ledger);
      },
      firstSubject: (since) =>
        git("log", "--reverse", "--format=%s", `${since}..HEAD`).split(/\r?\n/)[0] ?? "",
      submit: github.stackSubmitDrafts,
      findPr: github.getPrForBranch,
      afterLayer: () => enforceBudget(ledger),
    });
    if (built !== "complete") return { outcome: built, finished };

    for (const layer of layers) {
      if (!layer.pr) continue;
      try {
        github.describePr(layer.pr.number, layer.title, layerPrBody(layer, layers.length, issue));
      } catch (error) {
        note(ledger, `stack: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    state.built = true;
    save();
  }

  if (!opts.ci) return finish("complete");

  publishStackOnExit = () => publishStack(state);
  process.on("exit", () => publishStackOnExit?.());

  const outcome = await walkStack(state, {
    save,
    checkout,
    push: pushLayer,
    markReady: github.markPrReady,
    settle: async (layer, pr) => {
      note(ledger, `\n──────── stack walk: layer ${layer.number}/${layers.length} (${layer.branch}) ────────`);
      const review = await postRalph(layer.branch, pr, issue, ledger, opts, layer);
      if (review) {
        layer.openComments = review.outcome === "open" ? review.open.length : 0;
        layer.reviewed = review.outcome !== "no-review";
      }
      return review?.outcome === "aborted" ? "aborted" : "settled";
    },
    rebaseAbove: github.stackRebaseUpstack,
  });
  if (outcome === "review aborted") return { outcome, finished };

  // Complete: every layer was pushed on arrival. Conflict: nothing above can be.
  publishStackOnExit = undefined;
  if (outcome === "complete") return finish(describeWalk(layers));
  note(
    ledger,
    "\nstack: rebasing the layers above onto this one's fixes hit a conflict, and was rolled back. Run `gh stack rebase --upstack --no-trunk`, resolve it, then re-run ralph.",
  );
  return { outcome, finished };
}

/** Whether a local branch exists. */
function branchExists(branch: string): boolean {
  return (
    spawnSync("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], {
      stdio: "pipe",
    }).status === 0
  );
}

/** Push a layer the walk has rebased, refusing to overwrite commits ralph has not seen. */
function pushLayer(branch: string) {
  const result = spawnSync(
    "git",
    ["push", "--force-with-lease", "--force-if-includes", "origin", branch],
    { stdio: "inherit" },
  );
  if (result.status !== 0) {
    throw new Error(
      `could not push ${branch}. If it changed on GitHub since ralph last pushed it, run \`gh stack sync\`, then re-run ralph.`,
    );
  }
}

/**
 * Bring GitHub up to date with a walk that stopped early, so its stack is one
 * linear history there too. Best effort, since the process is on its way out:
 * resuming does the same work anyway.
 */
function publishStack(state: StackState) {
  const manual = "Run `gh stack rebase --upstack --no-trunk` and `gh stack push` to bring its PRs up to date.";
  try {
    if (git("status", "--porcelain") !== "") {
      console.error(`\nstack: not pushed, the working tree has uncommitted changes. ${manual}`);
      return;
    }
    const current = git("branch", "--show-current");
    if (!state.layers.some((l) => l.branch === current)) return;
    console.log("\nstack: pushing the layers above before stopping.");
    if (github.stackRebaseUpstack()) github.stackPush();
    else console.error(`stack: not pushed, rebasing hit a conflict. ${manual}`);
  } catch (error) {
    console.error(`\nstack: not pushed: ${error instanceof Error ? error.message : String(error)} ${manual}`);
  }
}
