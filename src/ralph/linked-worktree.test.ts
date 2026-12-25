import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  addWorktree,
  copyIncludedFiles,
  existingWorktreeBranch,
  mainCheckout,
  matchingDir,
  removeWorktree,
  worktreePath,
} from "./linked-worktree";

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf-8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

/** A throwaway repo with one commit, plus a root for its worktrees. */
function setup() {
  const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "brady-linked-test-")));
  const repo = path.join(tmp, "my-repo");
  fs.mkdirSync(path.join(repo, "pkg"), { recursive: true });
  git(repo, "init", "-q");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "t");
  fs.writeFileSync(path.join(repo, ".gitignore"), ".env\nnode_modules\n");
  fs.writeFileSync(path.join(repo, "pkg", "a.txt"), "one\n");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "init");
  return { repo, root: path.join(tmp, "worktrees") };
}

test("two issues get separate worktrees; the source checkout is untouched", () => {
  const { repo, root } = setup();
  const before = git(repo, "branch", "--show-current");
  fs.writeFileSync(path.join(repo, "dirty.txt"), "wip\n");
  const one = worktreePath(repo, 1, root);
  const two = worktreePath(repo, 2, root);
  addWorktree(repo, one, "feat/one");
  addWorktree(repo, two, "feat/two");

  assert.equal(existingWorktreeBranch(repo, one), "feat/one");
  assert.equal(existingWorktreeBranch(repo, two), "feat/two");
  assert.equal(git(repo, "branch", "--show-current"), before);
  assert.ok(!fs.existsSync(path.join(one, "dirty.txt")));
});

test("path is named after the main checkout, even from a linked worktree", () => {
  const { repo, root } = setup();
  const one = worktreePath(repo, 1, root);
  assert.equal(one, path.join(root, "my-repo", "issue-1"));
  addWorktree(repo, one, "feat/one");
  assert.equal(mainCheckout(one), repo);
  assert.equal(worktreePath(one, 1, root), one);
});

test("no worktree yet: undefined", () => {
  const { repo, root } = setup();
  assert.equal(existingWorktreeBranch(repo, worktreePath(repo, 1, root)), undefined);
});

test("refuses to reuse a dirty worktree or a foreign directory", () => {
  const { repo, root } = setup();
  const one = worktreePath(repo, 1, root);
  addWorktree(repo, one, "feat/one");
  fs.writeFileSync(path.join(one, "wip.txt"), "x\n");
  assert.throws(() => existingWorktreeBranch(repo, one), /uncommitted changes/);

  const other = worktreePath(repo, 2, root);
  fs.mkdirSync(other, { recursive: true });
  assert.throws(() => existingWorktreeBranch(repo, other), /not a worktree of this repo/);
  addWorktree(setup().repo, path.join(root, "foreign"), "feat/x");
  assert.throws(
    () => existingWorktreeBranch(repo, path.join(root, "foreign")),
    /not a worktree of this repo/,
  );
});

test("removal keeps the branch, and a re-add picks its commits back up", () => {
  const { repo, root } = setup();
  const one = worktreePath(repo, 1, root);
  addWorktree(repo, one, "feat/one");
  fs.writeFileSync(path.join(one, "b.txt"), "x\n");
  git(one, "add", ".");
  git(one, "commit", "-q", "-m", "slice");
  fs.writeFileSync(path.join(one, ".env"), "ignored files do not block removal\n");

  removeWorktree(repo, one);
  assert.ok(!fs.existsSync(one));
  addWorktree(repo, one, "feat/one");
  assert.ok(fs.existsSync(path.join(one, "b.txt")));
});

test("removal refuses to drop uncommitted work", () => {
  const { repo, root } = setup();
  const one = worktreePath(repo, 1, root);
  addWorktree(repo, one, "feat/one");
  fs.writeFileSync(path.join(one, "wip.txt"), "x\n");
  assert.throws(() => removeWorktree(repo, one), /uncommitted changes/);
  assert.ok(fs.existsSync(path.join(one, "wip.txt")));
});

test("removal unlinks a junction without emptying its target", () => {
  const { repo, root } = setup();
  const one = worktreePath(repo, 1, root);
  addWorktree(repo, one, "feat/one");
  const target = path.join(root, "shared-modules");
  fs.mkdirSync(target);
  fs.writeFileSync(path.join(target, "keep.txt"), "x\n");
  fs.mkdirSync(path.join(one, "node_modules"));
  fs.symlinkSync(target, path.join(one, "node_modules", "dep"), "junction");

  removeWorktree(repo, one);
  assert.ok(!fs.existsSync(one));
  assert.ok(fs.existsSync(path.join(target, "keep.txt")));
  assert.equal(git(repo, "worktree", "list").split("\n").length, 1);
});

test("a worktree deleted by hand can be added again", () => {
  const { repo, root } = setup();
  const one = worktreePath(repo, 1, root);
  addWorktree(repo, one, "feat/one");
  fs.rmSync(one, { recursive: true, force: true });
  addWorktree(repo, one, "feat/one");
  assert.equal(existingWorktreeBranch(repo, one), "feat/one");
});

test("a branch checked out elsewhere fails with git's reason", () => {
  const { repo, root } = setup();
  const current = git(repo, "branch", "--show-current");
  assert.throws(() => addWorktree(repo, worktreePath(repo, 1, root), current), /already/);
});

test(".worktreeinclude copies matching gitignored files only, without overwriting", () => {
  const { repo, root } = setup();
  const one = worktreePath(repo, 1, root);
  fs.writeFileSync(path.join(repo, ".env"), "A=1\n");
  fs.writeFileSync(path.join(repo, "pkg", ".env"), "B=1\n");
  fs.writeFileSync(path.join(repo, "notes.txt"), "untracked, not ignored\n");
  addWorktree(repo, one, "feat/one");
  assert.deepEqual(copyIncludedFiles(repo, one), []);

  fs.writeFileSync(path.join(repo, ".worktreeinclude"), ".env\nnotes.txt\n");
  // From a subdirectory: patterns still apply repo-wide.
  assert.deepEqual(copyIncludedFiles(path.join(repo, "pkg"), one).sort(), [".env", "pkg/.env"]);
  assert.ok(!fs.existsSync(path.join(one, "notes.txt")));
  assert.equal(git(one, "status", "--porcelain"), "");

  fs.writeFileSync(path.join(one, ".env"), "A=local\n");
  assert.deepEqual(copyIncludedFiles(repo, one), []);
  assert.equal(fs.readFileSync(path.join(one, ".env"), "utf-8"), "A=local\n");
});

test("a run started in a subdirectory lands in the same one", () => {
  const { repo, root } = setup();
  const one = worktreePath(repo, 1, root);
  addWorktree(repo, one, "feat/one");
  assert.equal(matchingDir(path.join(repo, "pkg"), one), path.join(one, "pkg", path.sep));
  assert.equal(path.resolve(matchingDir(repo, one)), one);
});
