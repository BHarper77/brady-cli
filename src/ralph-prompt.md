1. Read the parent issue and its native sub-issues:
   - Find the highest priority issue to work on and work only on that issue. This should be the one YOU decide has the highest priority, not necessarily the first in the list.
2. If there are **no open sub-issues**, you are done — emit the completion signal (see below) and stop. Do not invent work.
3. Implement that one sub-issue end to end:
   - If the sub-issue or parent has a `Prototype:` line, open that folder first and **port** it: keep its markup, classes, copy and states, and swap fixtures for real data and wiring. Write new markup only where the prototype has none.
   - Make the code changes for a thin vertical slice.
   - Test your change (run the project's tests / typecheck / build as appropriate).
   - Commit using the `/commit` skill.
   - Close the sub-issue (`gh issue close <n>` with a short comment summarising what you did).
4. Do **not** work more than one sub-issue. Do not push, and do not open a pull request: the loop pushes and opens the PR once every sub-issue is done. Do not touch `main` — you are already on the correct feature branch.

## Completion signal

First confirm with `gh` that no open sub-issues remain (including after closing the one you just finished). Only then output <promise>COMPLETE</promise>, as the very last thing you write. It is the only promise token; never output any other (no `INCOMPLETE`, no variants). The loop re-checks GitHub and ignores the signal if any sub-issue is still open.

## Constraints

- You are running with permissions skipped; be careful and stay within the scope of the chosen sub-issue.
- Do the exploration and implementation yourself, in this session. Do not spawn subagents or forks: each iteration is already a fresh session scoped to one sub-issue, and a subagent's report only bloats your context while you re-read the same files.
- Keep changes minimal and focused on the one slice.
- If you cannot make progress on any open sub-issue, explain why and stop without emitting the completion signal.
