// ---------------------------------------------------------------------------
// The dedicated git worktree a `brady ralph --worktree` run works in, so
// several runs can share one repo. One per parent issue, at a path derived from
// the issue number: a re-run finds the worktree (and branch) an interrupted run
// left behind. Every function throws with a user-facing message on failure.
// ---------------------------------------------------------------------------

import { spawnSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";

/** Lists gitignored files to copy into new worktrees. Same convention Claude Code uses. */
const INCLUDE_FILE = ".worktreeinclude";

function git(cwd: string, args: string[], input?: string) {
  return spawnSync("git", args, {
    cwd,
    input,
    encoding: "utf-8",
    stdio: "pipe",
    maxBuffer: 256 * 1024 * 1024,
  });
}

function gitOrThrow(cwd: string, args: string[]): string {
  const result = git(cwd, args);
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${(result.stderr ?? "").trim()}`);
  }
  return result.stdout.trim();
}

/** The .git directory shared by every worktree of the repo `cwd` is in. */
function commonGitDir(cwd: string): string {
  return fs.realpathSync.native(
    gitOrThrow(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]),
  );
}

/** Path of the repo's main checkout, even when `cwd` is in a linked worktree. */
export function mainCheckout(cwd: string): string {
  return path.dirname(commonGitDir(cwd));
}

/** Where a parent issue's worktree lives. Outside the repo, so nothing needs ignoring. */
export function worktreePath(
  cwd: string,
  issue: number,
  root: string = path.join(os.homedir(), ".brady", "worktrees"),
): string {
  return path.join(root, path.basename(mainCheckout(cwd)), `issue-${issue}`);
}

/**
 * The branch of the worktree an earlier run left at `dir`, or undefined when
 * there is none. Throws when what is there cannot safely be reused.
 */
export function existingWorktreeBranch(cwd: string, dir: string): string | undefined {
  if (!fs.existsSync(dir)) return undefined;

  if (!fs.existsSync(path.join(dir, ".git")) || commonGitDir(dir) !== commonGitDir(cwd)) {
    throw new Error(`${dir} exists but is not a worktree of this repo. Move or delete it, then retry.`);
  }
  const branch = gitOrThrow(dir, ["branch", "--show-current"]);
  if (branch === "") {
    throw new Error(`the worktree at ${dir} has no branch checked out. Check one out there, then retry.`);
  }
  if (gitOrThrow(dir, ["status", "--porcelain"]) !== "") {
    throw new Error(
      `the worktree at ${dir} has uncommitted changes, from an interrupted run or one still going. Commit or discard them there, then retry.`,
    );
  }
  return branch;
}

/** Add a worktree at `dir` on `branch`, creating the branch from `cwd`'s HEAD if it is new. */
export function addWorktree(cwd: string, dir: string, branch: string) {
  const exists =
    git(cwd, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).status === 0;
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  // A worktree deleted by hand stays registered, which blocks re-adding it.
  // Usually there is no such record, so failure here is expected.
  if (!fs.existsSync(dir)) git(cwd, ["worktree", "remove", dir]);
  gitOrThrow(cwd, ["worktree", "add", ...(exists ? [dir, branch] : ["-b", branch, dir])]);
}

/**
 * Copy the gitignored files `.worktreeinclude` matches (`.env` and the like)
 * into the worktree, leaving any already there alone. Returns what it copied.
 */
export function copyIncludedFiles(cwd: string, dir: string): string[] {
  const source = gitOrThrow(cwd, ["rev-parse", "--show-toplevel"]);
  if (!fs.existsSync(path.join(source, INCLUDE_FILE))) return [];

  const matched = git(source, [
    "ls-files", "-z", "--others", "--ignored", `--exclude-from=${INCLUDE_FILE}`,
  ]).stdout;
  if (!matched) return [];
  // Only what the repo itself ignores: anything else would dirty the worktree.
  const ignored = git(source, ["check-ignore", "-z", "--stdin"], matched).stdout;

  const copied: string[] = [];
  for (const file of ignored.split("\0").filter(Boolean)) {
    const target = path.join(dir, file);
    if (fs.existsSync(target)) continue;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(source, file), target);
    copied.push(file);
  }
  return copied;
}

/** The directory in the worktree matching `cwd`'s position in its own checkout. */
export function matchingDir(cwd: string, dir: string): string {
  const candidate = path.join(dir, gitOrThrow(cwd, ["rev-parse", "--show-prefix"]));
  return fs.existsSync(candidate) ? candidate : dir;
}

/**
 * Remove a finished run's worktree; the branch stays. Refuses if uncommitted
 * work is left in it. `cwd` must be outside `dir`.
 *
 * Node deletes the files, not `git worktree remove`: on Windows git follows
 * directory junctions and empties their targets, so a `node_modules` linked to
 * another checkout's would take the original with it. Node only unlinks them.
 */
export function removeWorktree(cwd: string, dir: string) {
  if (gitOrThrow(dir, ["status", "--porcelain"]) !== "") {
    throw new Error("it has uncommitted changes.");
  }
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  // The directory is gone, so this only drops git's record of it.
  gitOrThrow(cwd, ["worktree", "remove", dir]);
}

/** Prefix telling an agent it is in a linked worktree that may need setting up. */
export function worktreeNote(dir: string): string {
  return [
    `You are in a dedicated git worktree at \`${dir}\`. Other agents may be working in this repo's other checkouts right now.`,
    "",
    "- Stay in this directory; never edit, or switch branches in, another checkout.",
    "- Do not use `git stash`: the stash is shared between worktrees.",
    "- If dependencies are not installed here yet, install them first.",
    "",
    "---",
    "",
    "",
  ].join("\n");
}
