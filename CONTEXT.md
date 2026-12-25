# brady-cli

A personal CLI for scaffolding TypeScript projects and managing agent skills sourced from a personal dotfiles repository.

## Language

**Skill**:
A named, self-contained bundle of files (a directory) that teaches an agent a capability. Stored remotely in the dotfiles repo and downloaded into a project locally.

**Dotfiles repo**:
The remote source of truth (`bharper77/dotfiles`) where canonical skills live under `.agents/skills/`. This remote layout is fixed and does not change.
_Avoid_: "upstream" when ambiguous.

**Remote skills path**:
The path inside the dotfiles repo where skills are read from and pushed to. Always `.agents/skills/`.

**Local skills destination**:
The directory in the current project where a downloaded skill is written. Historically `.agents/skills/`; now chosen at download time from a fixed pick-list (`.claude/skills/` listed first, then `.agents/skills/`). The user is always prompted for this — in both the interactive picker and the direct `add <name>` path. The list is driven by a single shared constant so both `add` and `push` read the same options. No semantic default is set (no `initialValue`), consistent with the existing skills multiselect. The directory prompt always comes last — after the skill(s) are determined (multiselect → directory in `add`; the skill arg is already known in `push`).

### Ralph

**Ralph loop**:
An autonomous loop that re-spawns a fresh agent (`claude -p`) once per iteration to work a **parent issue**'s **sub-issues** to completion. The loop itself is "dumb" — it spawns, counts iterations, and watches for the **completion signal**; the agent does the work.

**Run**:
One `brady ralph` invocation, start to finish: the **ralph loop** plus **post-ralph**. Made of iterations, each of which is one fresh agent session.
_Avoid_: "session" for a run — a session is one iteration's agent transcript, and a run holds many.

**Run worktree**:
The dedicated git worktree a **run** works in under `--worktree`, so several **runs** can share one repo. One per **parent issue**, at `~/.brady/worktrees/<repo>/issue-<n>`: a re-run resumes the worktree and branch an earlier one left. Removed (branch kept) when the **outcome** is complete, kept otherwise. Opt-in, because a fresh worktree has no installed dependencies and only the gitignored files `.worktreeinclude` names.

**Run log**:
The one file a **run** leaves behind in the user's home directory, for reading after the fact by a person or by the `retro` skill. Holds the run's header (repo, branch, parent issue, models), one section per iteration with the agent's prose digest, stats, and the agent session id that locates its full transcript, and a closing **outcome**. Written as the run goes, so a run that dies still leaves one.

**Outcome**:
The closing line of a **run log** naming why the run ended: complete (with a note when review comments are still open, or the final commit was never reviewed), budget reached, max iterations, pr failed, ci still failing, ci never started (GitHub refused to start a job, e.g. over billing), ci fix push failed, empty layer (stacked: an iteration committed nothing), restack conflict (stacked: a **layer**'s fixes clash with one above), review aborted, error, interrupted (Ctrl+C or a closed terminal), or exited with a code. A usage limit is never an outcome: the run waits for the reset and carries on. Its absence means the process was killed hard, not that the run stopped on its own.

**Parent issue**:
A GitHub issue holding the shared brief (problem, solution, decisions, testing, out-of-scope) plus a set of **sub-issues**. The unit `brady ralph <issue>` is pointed at.

**Sub-issue**:
A thin, vertically-sliced **native GitHub sub-issue** under a **parent issue**. One sub-issue is the unit of work for a single **ralph loop** iteration. Open sub-issues are the queue; closed sub-issues are progress. The agent picks which open sub-issue to work next by its own judgment — there is no declared dependency ordering.

**Completion signal**:
The literal token `<promise>COMPLETE</promise>` the agent emits when no open **sub-issue** remains. Detecting it in a run's output is the **ralph loop**'s stop point. The loop then pushes the branch and opens the PR itself; a cheap agent only drafts the title and body. Iteration agents commit but never push.

**Post-ralph**:
The phase that runs after the **completion signal**: **review rounds** until no comment is open, then the CI watch/fix loop until the checks are green, then both again if CI fixes pushed anything, so no push goes unreviewed. Review goes first because its fixes invalidate any earlier CI result. It takes one of two shapes — against a single PR, or, in stacked mode, as a **stack walk**. Every part of it spends against the same run-wide cost ledger, so `--budget` bounds the whole run. `brady ralph-review <parent-issue>` enters the same **review round** directly, against a PR that already exists — no **ralph loop** in front of it.

**Stack**:
An ordered chain of branches, each PR targeting the branch below it, so every PR's diff shows only its own **layer**. Owned entirely by the **ralph loop** — the agent never runs a stack command. Opt-in via `--stacked`.

**Layer**:
One branch and its PR within a **stack**: the output of a single **ralph loop** iteration, and therefore one **sub-issue**'s worth of work. Named positionally from the branch stem (`feat/foo-01`, `feat/foo-02`, …) because the branch is created before the agent picks its **sub-issue**; the PR title carries the meaning. Which **sub-issue** a **layer** implemented is recovered by the loop, not declared by the agent — the one that closed during that iteration.

**Stack walk**:
**Post-ralph** in stacked mode: a bottom-up traversal of the **layers**, running the full review-then-CI sequence against each **layer**'s own PR before moving up. Bottom-up so that each **layer** is reviewed against a base already carrying the fixes below it. Layers are submitted as drafts while the **ralph loop** builds the **stack**, and the walk marks each ready as it arrives — so each **layer** is reviewed exactly once, not once per push of the layers beneath it. After a **layer** settles, the loop rebases the layers above onto its fixes and pushes them. Only the **layer** being visited is pushed, so CI re-runs on one PR per step; the rest are pushed if the run stops early. A stopped **stack** resumes when the same command is run again, from a state file in the repo's git directory that is deleted on completion.
_Avoid_: calling the whole traversal a **review round** — the walk visits layers, a round is one pass over one layer's PR.

**Automated review**:
The native GitHub PR review — a body plus line-anchored comments — posted by a review workflow in the repo under test (by default `claude-code-review.yml`). Whether a push has been reviewed is asked of its own head sha, so an earlier push's review is never mistaken for it. Its comments are read across the whole PR: one left on an earlier push counts until its thread is resolved.

**Review round**:
One pass of: wait for the **automated review** of the current head sha → **triage** every comment open on the PR → run a fresh agent per **fix group** → push once. Every comment the round touches ends with a reply and a resolved thread, whether it was fixed, dismissed, or argued out of by the agent that read the code — so the next round reads only what the reviewer has said since. The push at the end of a round retriggers the review, and rounds repeat until it leaves nothing open. `--review-max-rounds` (default 10) is the backstop against a reviewer and fixer that never agree: past it the final push is still reviewed, and what is open is listed for a person instead of fixed.
_Avoid_: treating a round as a per-comment unit — the round is the batch, the iteration is the **fix group**.

**Dry run**:
A **review round** that stops after **triage** and prints its **verdicts** — no replies posted, no code changed, nothing pushed. The way to check whether triage can tell a real defect from something the brief already settled, before trusting it to spend an iteration per **fix group**. Reports the dismissals as well as the fixes, since triage waving away a real defect is the failure mode worth catching.

**Review skill**:
One of the skills that hold the canonical review process — `review` posts the **automated review**, `review-triage` judges its comments, `review-fix` acts on the survivors — synced from dotfiles into the repo under test. The loop owns orchestration (which comment, which agent, when to push); a **review skill** owns judgement, so it can change without a CLI release. The skills set `disable-model-invocation`, which the `Skill` tool enforces against headless agents too, so the loop reads each SKILL.md and embeds its body in the prompt, adding only the loop's own overrides. A missing or empty one stops the run at preflight, before the first iteration spends anything, rather than when the phase finally reaches for it.
_Avoid_: restating a skill's rules in a prompt — two copies of the judgement is the thing this split exists to prevent.

**Triage**:
A single iteration that judges every comment in an **automated review** against the **parent issue**'s brief and its **sub-issues**, before any code is changed. The judgement is the `review-triage` **review skill**'s: it replies on every thread — why a dismissal stands, or what a **valid** comment needs — and resolves the dismissals, leaving the rest open for the fix agents. The loop adds one thing, a **verdicts** file it reads back, because an agent's prose is not a parseable contract. Its purpose is that a reviewer who has seen only the diff does not get to overrule decisions the brief already settled. During a **stack walk** it judges against the **layer**'s own **sub-issue**, with the parent brief as context rather than scope — otherwise a genuine gap gets dismissed as "a later slice handles it" when in a **stack** that later slice is a different PR that also needs the fix.

**Verdict**:
Per-comment output of **triage**: `valid` (worth an iteration) or invalid (explained away in a reply and resolved there and then), plus a one-sentence reason handed on to the fix agent, and optionally a **fix group** label. A missing or unreadable verdicts file aborts the review phase; comments the file leaves out get one re-triage, and still missing after it aborts too — guessing either way would either drop a finding or spend a fix agent on a comment nobody judged. An open thread is therefore the **review round**'s work list, and a resolved one is settled business: that, not the file, is what survives between a **triage** and a fix run in separate sessions.

**Fix group**:
The valid comments **triage** judged to need the same change (same pattern, fixed the same way), marked by a shared label in their **verdicts**. The unit of one fix iteration: one fresh agent makes the change once, in one commit, then replies on and resolves every thread in the group. The loop resolves a thread only on evidence — a commit landed, or the agent replied on it — and otherwise leaves it open and flags it as unaddressed. A valid comment with no label is a group of one. Exists so a reviewer repeating one finding across six lines costs one context read, build, and test run, not six.
_Avoid_: grouping by file or proximity — a group is one fix, not one neighbourhood.

## Relationships

- A **Skill** is read from the **Remote skills path** and written to the **Local skills destination**
- The **Remote skills path** and **Local skills destination** are independent — changing one does not change the other
- `push` resolves the **Local skills destination** by auto-detection: it checks both known destinations, uses the one present, and only prompts when the skill exists in both
- A **Ralph loop** reads a **parent issue** and its **sub-issues**; each iteration closes at most one **sub-issue**
- The **completion signal** terminates the **ralph loop**; the max-iterations cap bounds it
- **Post-ralph** begins where the **ralph loop** ends: **review rounds** until nothing is open, then CI green, repeating if CI fixes pushed
- A **review round** reads one **automated review**; **triage** turns its comments into **verdicts**; each **fix group** of valid **verdicts** gets its own fresh agent, exactly as each **sub-issue** does
- A **review round** pushes once, not once per comment — one push means one CI run and one new review, not one per fix
- A **stack** is built by the **ralph loop** one **layer** per iteration; a **stack walk** then visits those **layers** bottom-up, and each visit is an ordinary **post-ralph** against that **layer**'s PR
- A **layer** maps to exactly one **sub-issue**, and that mapping is what scopes its **triage**
- A **verdict** whose defect originates in a **layer** below the one being walked is reported, not fixed — routing a fix downward would reopen a **layer** the walk has already finished

## Flagged ambiguities

- `SKILLS_PATH` originally meant both the remote source and the local destination. Resolved: these are distinct concepts — **Remote skills path** (fixed, `.agents/skills`) vs **Local skills destination** (selectable).
