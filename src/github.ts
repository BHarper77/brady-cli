import * as p from "@clack/prompts";
import { execSync, spawnSync } from "child_process";
import { DOTFILES_OWNER, DOTFILES_REPO, REMOTE_SKILLS_PATH } from "./config";

// ---------------------------------------------------------------------------
// The single place that knows the `gh` CLI exists. Everything above this seam
// talks in terms of skills, issues, and branches — never API paths, base64,
// or sha-before-PUT.
// ---------------------------------------------------------------------------

/** GitHub `gh api` contents entry. Private wire shape. */
type GhContentEntry = {
  name: string;
  type: "file" | "dir" | "symlink" | "submodule";
  path: string;
};

type GhFileEntry = GhContentEntry & {
  content: string;
  encoding: string;
  sha: string;
};

type GhRef = {
  object: { sha: string };
};

/** Read a `gh api` endpoint and parse it as JSON. */
function ghApiJson<T>(apiPath: string): T {
  const output = execSync(`gh api ${apiPath}`, { encoding: "utf-8" });
  return JSON.parse(output) as T;
}

/** Run a GraphQL query/mutation through `gh api graphql` and parse the result. */
function ghGraphql<T>(query: string, fields: Record<string, string> = {}): T {
  const args = ["api", "graphql", "-f", `query=${query}`];
  for (const [key, value] of Object.entries(fields)) args.push("-F", `${key}=${value}`);

  const result = spawnSync("gh", args, { encoding: "utf-8", stdio: "pipe" });
  if (result.status !== 0) {
    throw new Error(`gh api graphql failed: ${result.stderr?.trim() ?? ""}`);
  }
  return (JSON.parse(result.stdout) as { data: T }).data;
}

/** `owner/repo` of the repository the working directory belongs to. */
function currentRepo(): { owner: string; name: string } {
  const nwo = ghApiJson<{ owner: { login: string }; name: string }>("repos/{owner}/{repo}");
  return { owner: nwo.owner.login, name: nwo.name };
}

/** Write to a `gh api` endpoint with a JSON body on stdin. */
function ghApiWrite(method: "POST" | "PUT", apiPath: string, body: unknown) {
  execSync(`gh api --method ${method} ${apiPath} --input -`, {
    input: JSON.stringify(body),
    encoding: "utf-8",
  });
}

const dotfilesContents = (subPath: string) =>
  `repos/${DOTFILES_OWNER}/${DOTFILES_REPO}/contents/${REMOTE_SKILLS_PATH}/${subPath}`;

/**
 * Ensure the `gh` CLI is authenticated, prompting an interactive login when it
 * is not. Exits the process if the user declines or login fails.
 */
export async function ensureAuth() {
  try {
    execSync("gh auth status", { stdio: "pipe" });
  } catch {
    p.intro("GitHub authentication required");
    const answer = await p.confirm({
      message:
        "You are not authenticated with GitHub CLI. Run `gh auth login` now?",
    });

    if (p.isCancel(answer) || !answer) {
      console.error(
        "Error: Not authenticated. Run `gh auth login` to authenticate, then retry.",
      );
      process.exit(1);
    }

    const result = spawnSync("gh", ["auth", "login"], {
      stdio: "inherit",
      shell: "powershell.exe",
    });
    if (result.status !== 0) {
      console.error(
        "Authentication failed. Run `gh auth login` to authenticate, then retry.",
      );
      process.exit(1);
    }
  }
}

// --- Skills in the dotfiles repo -------------------------------------------

/** Directory names under the remote skills path — the available skills. */
export function listSkillNames(): string[] {
  const entries = ghApiJson<GhContentEntry[]>(dotfilesContents(""));
  return entries.filter((e) => e.type === "dir").map((e) => e.name);
}

/** File names inside a remote skill directory. */
export function listSkillFiles(skill: string): string[] {
  const entries = ghApiJson<GhContentEntry[]>(dotfilesContents(skill));
  return entries.filter((e) => e.type === "file").map((e) => e.name);
}

/** Decoded UTF-8 contents of a single remote skill file. */
export function readSkillFile(skill: string, filename: string): string {
  const entry = ghApiJson<GhFileEntry>(dotfilesContents(`${skill}/${filename}`));
  return Buffer.from(entry.content, "base64").toString("utf-8");
}

/** The sha of an existing remote skill file, or undefined if it does not exist. */
export function getSkillFileSha(
  skill: string,
  filename: string,
): string | undefined {
  try {
    return ghApiJson<GhFileEntry>(dotfilesContents(`${skill}/${filename}`)).sha;
  } catch {
    return undefined;
  }
}

/**
 * Create or update a remote skill file on the given branch. Pass the current
 * sha when overwriting an existing file (omit to create). Throws on failure.
 */
export function putSkillFile(args: {
  skill: string;
  filename: string;
  content: string;
  branch: string;
  sha?: string;
}) {
  const body: Record<string, string> = {
    message: `chore: update skill ${args.skill}`,
    content: Buffer.from(args.content, "utf-8").toString("base64"),
    branch: args.branch,
  };
  if (args.sha !== undefined) {
    body.sha = args.sha;
  }
  ghApiWrite("PUT", dotfilesContents(`${args.skill}/${args.filename}`), body);
}

/** Branch off the dotfiles repo's `main`. Throws if the branch already exists. */
export function createBranch(branch: string) {
  const mainRef = ghApiJson<GhRef>(
    `repos/${DOTFILES_OWNER}/${DOTFILES_REPO}/git/refs/heads/main`,
  );
  ghApiWrite("POST", `repos/${DOTFILES_OWNER}/${DOTFILES_REPO}/git/refs`, {
    ref: `refs/heads/${branch}`,
    sha: mainRef.object.sha,
  });
}

/** Open a PR for a skill update on the dotfiles repo. Returns the PR URL. */
export function createSkillPr(skill: string, branch: string): string {
  return execSync(
    `gh pr create --repo ${DOTFILES_OWNER}/${DOTFILES_REPO} --head ${branch} --base main --title "chore: update skill ${skill}" --body ""`,
    { encoding: "utf-8", shell: "powershell.exe" },
  ).trim();
}

// --- Issues in the current repo --------------------------------------------

/** Open + closed sub-issues of a parent issue in the current repo. */
export function listSubIssues(
  issue: number,
): { number: number; title: string; state: string }[] {
  return ghApiJson<{ number: number; title: string; state: string }[]>(
    `repos/{owner}/{repo}/issues/${issue}/sub_issues`,
  );
}

/** Title of an issue in the current repo, or "" if it cannot be read. */
export function getIssueTitle(issue: number): string {
  try {
    return execSync(`gh issue view ${issue} --json title -q .title`, {
      encoding: "utf-8",
    }).trim();
  } catch {
    return "";
  }
}

// --- Stacked PRs (`gh stack`, github/gh-stack extension) --------------------

/** Run a `gh stack` command non-interactively and return its exit code. */
function runGhStack(...args: string[]): number | null {
  return spawnSync("gh", ["stack", ...args], {
    // No stdin: gh-stack opens an editor or prompts when it thinks it has a terminal.
    stdio: ["ignore", "inherit", "inherit"],
    env: { ...process.env, GH_PROMPT_DISABLED: "1" },
  }).status;
}

/** Run a `gh stack` command, throwing when it fails. */
function ghStack(...args: string[]) {
  const status = runGhStack(...args);
  if (status !== 0) throw new Error(`\`gh stack ${args.join(" ")}\` failed (exit ${status}).`);
}

/** Whether the `gh stack` extension is installed. */
export function hasGhStackExtension(): boolean {
  const result = spawnSync("gh", ["extension", "list"], { encoding: "utf-8", stdio: "pipe" });
  return result.status === 0 && result.stdout.includes("github/gh-stack");
}

/** Start a stack on `base` whose bottom layer is the existing branch `branch`. */
export function stackInit(base: string, branch: string) {
  ghStack("init", "--base", base, branch);
}

/** Add a layer branch on top of the current stack and check it out. */
export function stackAddLayer(branch: string) {
  ghStack("add", branch);
}

/** Push every layer, opening a draft PR for any that has none. */
export function stackSubmitDrafts() {
  ghStack("submit", "--auto");
}

/** gh-stack's exit code for a rebase that hit a conflict. */
const STACK_CONFLICT = 3;

/** Whether the checked-out branch belongs to a stack gh-stack knows about. */
export function inStack(): boolean {
  return spawnSync("gh", ["stack", "view", "--json"], { stdio: "ignore" }).status === 0;
}

/**
 * Rebase the layers above the checked-out one onto it, locally: nothing is
 * pushed, so no CI runs. False on a conflict, which is rolled back, leaving
 * every branch as it was.
 */
export function stackRebaseUpstack(): boolean {
  const status = runGhStack("rebase", "--upstack", "--no-trunk");
  if (status === 0) return true;
  if (status !== STACK_CONFLICT) {
    throw new Error(`\`gh stack rebase\` failed (exit ${status}).`);
  }
  runGhStack("rebase", "--abort");
  return false;
}

/** Push every layer. */
export function stackPush() {
  ghStack("push");
}

/** Mark a branch's draft PR ready for review. */
export function markPrReady(branch: string) {
  const result = spawnSync("gh", ["pr", "ready", branch], { stdio: "inherit" });
  if (result.status !== 0) throw new Error(`\`gh pr ready ${branch}\` failed.`);
}

/** Replace a PR's title and body. */
export function describePr(pr: number, title: string, body: string) {
  const result = spawnSync(
    "gh",
    ["api", "-X", "PATCH", `repos/{owner}/{repo}/pulls/${pr}`, "-f", `title=${title}`, "-f", `body=${body}`],
    { encoding: "utf-8", stdio: "pipe" },
  );
  if (result.status !== 0) {
    throw new Error(`could not update PR #${pr}: ${result.stderr?.trim() ?? ""}`);
  }
}

// --- Pull requests + CI in the current repo --------------------------------

/** The open PR for a branch, or undefined if none exists. */
export function getPrForBranch(
  branch: string,
): { number: number; url: string } | undefined {
  try {
    const output = execSync(`gh pr view ${branch} --json number,url`, {
      encoding: "utf-8",
      stdio: "pipe",
    });
    return JSON.parse(output) as { number: number; url: string };
  } catch {
    return undefined;
  }
}

/**
 * The sha a branch points at on the remote, or undefined if unreadable. Asks
 * git rather than the PR, whose head can lag for a moment after a push.
 */
export function getRemoteHeadSha(branch: string): string | undefined {
  const result = spawnSync("git", ["ls-remote", "origin", `refs/heads/${branch}`], {
    encoding: "utf-8",
    stdio: "pipe",
  });
  if (result.status !== 0) return undefined;
  return result.stdout.split(/\s/)[0] || undefined;
}

/** The repo's default branch, e.g. "main". */
export function getDefaultBranch(): string {
  return execSync("gh repo view --json defaultBranchRef -q .defaultBranchRef.name", {
    encoding: "utf-8",
    stdio: "pipe",
  }).trim();
}

/** Open a PR from `head` into `base`. Returns the PR URL; throws on failure. */
export function createPr(args: {
  head: string;
  base: string;
  title: string;
  bodyFile: string;
}): string {
  const result = spawnSync(
    "gh",
    [
      "pr",
      "create",
      "--head",
      args.head,
      "--base",
      args.base,
      "--title",
      args.title,
      "--body-file",
      args.bodyFile,
    ],
    { encoding: "utf-8", stdio: "pipe" },
  );
  if (result.status !== 0) {
    throw new Error(`gh pr create failed: ${result.stderr?.trim() ?? ""}`);
  }
  return result.stdout.trim();
}

/** One check on a PR, as `gh pr checks --json` reports it. */
export type PrCheck = {
  name: string;
  /** pass | fail | pending | skipping | cancel */
  bucket: string;
  /** Display name of the workflow the check belongs to. */
  workflow: string;
  /** Page the check links to; an Actions job's ends in `/job/<id>`. */
  link: string;
};

/**
 * The checks on a branch's PR head, or [] when none are reported (yet).
 * gh exits non-zero while checks are pending or failing, so the JSON is read
 * regardless of the exit code.
 */
export function listPrChecks(branch: string): PrCheck[] {
  const result = spawnSync(
    "gh",
    ["pr", "checks", branch, "--json", "name,bucket,workflow,link"],
    { encoding: "utf-8", stdio: "pipe" },
  );
  try {
    const parsed = JSON.parse(result.stdout) as unknown;
    return Array.isArray(parsed) ? (parsed as PrCheck[]) : [];
  } catch {
    return [];
  }
}

/** What a failed Actions job left behind, as far as telling whether it ran. */
export type FailedJob = {
  steps: unknown[];
  /** Messages GitHub attached to the job. */
  annotations: string[];
};

/**
 * The Actions job behind a check, or undefined when the check is not an Actions
 * job or can't be read.
 */
export function getFailedJob(check: PrCheck): FailedJob | undefined {
  const id = check.link.match(/\/actions\/runs\/\d+\/job\/(\d+)/)?.[1];
  if (!id) return undefined;
  try {
    const job = ghApiJson<{ steps?: unknown[] }>(`repos/{owner}/{repo}/actions/jobs/${id}`);
    // A job's id is also its check run's id.
    const annotations = ghApiJson<{ message: string }[]>(
      `repos/{owner}/{repo}/check-runs/${id}/annotations`,
    );
    return { steps: job.steps ?? [], annotations: annotations.map((a) => a.message) };
  } catch {
    return undefined;
  }
}

/**
 * Display name of a workflow file in the current repo (the `name:` that
 * checks report under), or undefined when the repo has no such workflow.
 */
export function getWorkflowName(file: string): string | undefined {
  try {
    return ghApiJson<{ name: string }>(`repos/{owner}/{repo}/actions/workflows/${file}`).name;
  } catch {
    return undefined;
  }
}

// --- Automated PR reviews ---------------------------------------------------
//
// The review is posted by a GitHub Actions workflow as a *native* PR review:
// a body plus line-anchored review comments. Whether a push has been reviewed
// is asked per head sha, so an earlier push's review is never mistaken for it.
// Comments are read per PR: one left on an earlier push stays open until its
// thread is resolved.

/** A workflow run's state, as far as the review wait cares. */
export type WorkflowRunState =
  | { status: "missing" }
  | { status: "running" }
  | { status: "completed"; conclusion: string };

type GhRun = {
  headSha: string;
  status: string;
  conclusion: string;
  databaseId: number;
};

/**
 * State of the most recent run of `workflow` against `sha`. "missing" covers
 * both "not queued yet" and "this repo has no such workflow" — the caller
 * distinguishes them by how long it has been waiting.
 */
export function getWorkflowRunForSha(
  workflow: string,
  sha: string,
): WorkflowRunState {
  let runs: GhRun[];
  try {
    const output = execSync(
      `gh run list --workflow ${workflow} --limit 30 --json headSha,status,conclusion,databaseId`,
      { encoding: "utf-8", stdio: "pipe" },
    );
    runs = JSON.parse(output) as GhRun[];
  } catch {
    return { status: "missing" };
  }

  // gh lists newest first, so the first match is the latest attempt for the sha.
  // A skipped run reviewed nothing: it is what a draft guard leaves behind, and
  // the real run follows on the same sha once the PR is marked ready.
  const run = runs.find((r) => r.headSha === sha && r.conclusion !== "skipped");
  if (!run) return { status: "missing" };
  if (run.status !== "completed") return { status: "running" };
  return { status: "completed", conclusion: run.conclusion };
}

/** A submitted PR review. */
export type PrReview = {
  id: number;
  body: string;
  state: string;
  commitId: string;
  author: string;
};

/** The line-anchored comment that opened a review thread. */
export type PrReviewComment = {
  id: number;
  path: string;
  line: number | null;
  body: string;
  url: string;
  /** GraphQL node id of the thread: the handle needed to resolve it. */
  threadId: string;
};

type GhThreadPage = {
  repository: {
    pullRequest: {
      reviewThreads: {
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
        nodes: {
          id: string;
          isResolved: boolean;
          comments: {
            nodes: {
              databaseId: number;
              state: string;
              path: string;
              line: number | null;
              originalLine: number | null;
              body: string;
              url: string;
            }[];
          };
        }[];
      };
    };
  };
};

/**
 * The opening comment of every unresolved thread on the PR, whichever push it
 * was left on. Threads are a GraphQL-only concept: the REST comment payload
 * does not say whether its conversation has been resolved. Throws when GitHub
 * cannot be read, since "unreadable" must not pass for "nothing open".
 */
export function listOpenReviewComments(pr: number): PrReviewComment[] {
  const { owner, name } = currentRepo();
  const open: PrReviewComment[] = [];
  let after: string | null = null;

  do {
    const page: GhThreadPage = ghGraphql<GhThreadPage>(
      `query($owner: String!, $name: String!, $pr: Int!, $after: String) {
        repository(owner: $owner, name: $name) {
          pullRequest(number: $pr) {
            reviewThreads(first: 100, after: $after) {
              pageInfo { hasNextPage endCursor }
              nodes {
                id
                isResolved
                comments(first: 1) {
                  nodes { databaseId state path line originalLine body url }
                }
              }
            }
          }
        }
      }`,
      { owner, name, pr: String(pr), ...(after ? { after } : {}) },
    );
    const { nodes, pageInfo } = page.repository.pullRequest.reviewThreads;

    for (const thread of nodes) {
      const first = thread.comments.nodes[0];
      // PENDING is the user's own unsubmitted draft, visible only to them.
      if (thread.isResolved || !first || first.state === "PENDING") continue;
      open.push({
        id: first.databaseId,
        path: first.path,
        // A comment whose line has since shifted out of the diff reports a null
        // `line`; `originalLine` still points at where it was written.
        line: first.line ?? first.originalLine,
        body: first.body,
        url: first.url,
        threadId: thread.id,
      });
    }
    after = pageInfo.hasNextPage ? pageInfo.endCursor : null;
  } while (after);

  return open;
}

/** Mark a review thread resolved. */
export function resolveReviewThread(threadId: string) {
  ghGraphql(
    `mutation($threadId: ID!) {
      resolveReviewThread(input: { threadId: $threadId }) { thread { isResolved } }
    }`,
    { threadId },
  );
}

type GhReview = {
  id: number;
  body: string;
  state: string;
  commit_id: string;
  user: { login: string } | null;
};

type GhReviewComment = {
  id: number;
  in_reply_to_id?: number | null;
};

/** Reviews submitted against exactly `sha`. */
export function listReviewsForSha(pr: number, sha: string): PrReview[] {
  const reviews = ghApiJson<GhReview[]>(
    `repos/{owner}/{repo}/pulls/${pr}/reviews --paginate`,
  );
  return reviews
    .filter((r) => r.commit_id === sha && r.state !== "PENDING")
    .map((r) => ({
      id: r.id,
      body: r.body ?? "",
      state: r.state,
      commitId: r.commit_id,
      author: r.user?.login ?? "",
    }));
}

/**
 * Every reply on the PR's review threads, keyed by the comment it answers:
 * parent comment id → reply ids. Compared before and after a fix run, it shows
 * which threads the agent actually answered.
 */
export function listReplyIds(pr: number): Map<number, number[]> {
  const comments = ghApiJson<GhReviewComment[]>(
    `repos/{owner}/{repo}/pulls/${pr}/comments --paginate`,
  );
  const replies = new Map<number, number[]>();
  for (const c of comments) {
    if (c.in_reply_to_id == null) continue;
    const list = replies.get(c.in_reply_to_id) ?? [];
    list.push(c.id);
    replies.set(c.in_reply_to_id, list);
  }
  return replies;
}
