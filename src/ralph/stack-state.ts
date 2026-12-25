// ---------------------------------------------------------------------------
// Where a `--stacked` run keeps its state, so a stopped one can be resumed. In
// the git directory every worktree of the repo shares: never committed, and
// found from any checkout.
// ---------------------------------------------------------------------------

import { spawnSync } from "child_process";
import fs from "fs";
import path from "path";
import { StackState } from "./stack";

/** The issue's state file, or undefined outside a git repo. */
export function stackStatePath(cwd: string, issue: number): string | undefined {
  const result = spawnSync(
    "git",
    ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    { cwd, encoding: "utf-8", stdio: "pipe" },
  );
  if (result.status !== 0) return undefined;
  return path.join(result.stdout.trim(), "brady", `stack-${issue}.json`);
}

/** The state an unfinished run left, or undefined when there is none. Throws when unreadable. */
export function loadStackState(file: string): StackState | undefined {
  if (!fs.existsSync(file)) return undefined;
  try {
    return JSON.parse(fs.readFileSync(file, "utf-8")) as StackState;
  } catch (error) {
    throw new Error(`could not read ${file}: ${String(error)}`);
  }
}

/** Write the state in one step, so a run killed mid-write leaves the last good one. */
export function saveStackState(file: string, state: StackState) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(state, null, 2));
  fs.renameSync(`${file}.tmp`, file);
}
