
## Stacked run

This run opens one pull request per sub-issue, each layered on the one below. The loop has already created and checked out this layer's branch, and it owns every stack operation.

- Do **not** run `git branch`, `git checkout`, `git switch`, `git rebase`, `git push`, `gh pr create`, or any `gh stack` command. Commit on the current branch and nothing else. The loop pushes the stack and opens the PRs.
- **Leave a clean working tree.** Commit everything you intend to keep; anything left uncommitted is carried into the next layer.
