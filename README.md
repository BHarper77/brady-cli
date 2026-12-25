# brady-cli

Personal CLI for project scaffolding and agent skill management.

## Installation

```sh
npm install -g brady-cli
# or
pnpm add -g brady-cli
```

Requires [GitHub CLI](https://cli.github.com/) (`gh`) to be installed and authenticated for skills commands.

## Commands

### `brady init`

Scaffold a new TypeScript Node.js project.

```sh
brady init -d my-project
```

| Option                        | Description                        |
| ----------------------------- | ---------------------------------- |
| `-d, --directory <directory>` | Directory name for the new project |

---

### `brady skills list`

List all available skills from the dotfiles repo.

```sh
brady skills list
```

Prints each skill name fetched from `bharper77/dotfiles` → `.agents/skills/`.

---

### `brady skills add`

Interactively select and download one or more skills relative to your current working directory.

```sh
brady skills add
```

Use **space** to toggle skills and **enter** to confirm your selection. After choosing skills, you'll be asked which directory to download into — `.claude/skills/` or `.agents/skills/`.

---

### `brady skills add <name>`

Download a specific skill directly without the skill picker.

```sh
brady skills add my-skill
```

You'll still be prompted for the destination directory (`.claude/skills/` or `.agents/skills/`).

---

### `brady ralph <issue>`

Work a parent issue's sub-issues autonomously, one fresh `claude -p` per iteration, then open and settle the PR. See `brady ralph --help` for all options.

To run several loops in one repo at once, pass `--worktree` in each terminal:

```sh
brady ralph 12 --worktree
brady ralph 15 --worktree
```

- Each run gets its own worktree at `~/.brady/worktrees/<repo>/issue-<n>`. New branches start from your current `HEAD`; your checkout is untouched and may be dirty.
- The worktree is removed when the run completes (the branch stays). If the run stops early it is kept, and re-running the same command resumes it. Commit or discard any uncommitted changes there first.
- Gitignored files such as `.env` are not in a new worktree. List them in a `.worktreeinclude` file (gitignore syntax) at the repo root to have them copied in. The agent installs dependencies itself.
- Don't run the same issue twice at once: both would share a worktree.

---

### `brady ralph <issue> --stacked`

Open one PR per sub-issue, each stacked on the last, instead of one PR for the whole parent issue. The PRs are built as drafts, then reviewed and brought to green bottom-up. You merge them.

- Needs `gh extension install github/gh-stack`.
- The repo's review workflow should skip drafts and trigger on `ready_for_review`; ralph warns if it doesn't.
- Combines with `--worktree`. A completed run's worktree takes the local stack tracking with it: `gh stack checkout <pr>` brings it back.
- If it stops early, re-run the same command to carry on. PRs already settled are skipped. Commit or discard any uncommitted changes first.
- Merge soon after it finishes: once `main` moves, GitHub may want the whole stack rebased, which re-runs CI on every PR.

---

## Local Dev Workflow

```sh
# Install dependencies
pnpm install

# Build
pnpm run build

# Run locally (after build)
pnpm brady skills list
pnpm brady init -d my-project
```

## Releasing

This package uses [semantic-release](https://github.com/semantic-release/semantic-release) for fully automated versioning and publishing based on [Conventional Commits](https://www.conventionalcommits.org/).

### How it works

Merging to `main` triggers the Publish workflow, which:

1. Analyzes commits since the last release to determine the semver bump (`fix:` → patch, `feat:` → minor, `BREAKING CHANGE` → major)
2. Updates `CHANGELOG.md` and bumps the version in `package.json`
3. Publishes to npm via `pnpm publish`
4. Commits the updated files back and creates a GitHub release

**No manual steps are needed.** Just write commits using Conventional Commit messages:

| Commit prefix                            | Version bump |
| ---------------------------------------- | ------------ |
| `fix:`                                   | patch        |
| `feat:`                                  | minor        |
| `feat!:` or `BREAKING CHANGE:` in footer | major        |

### Your workflow

1. **Make changes** using Conventional Commit messages, e.g.:

   ```sh
   git commit -m "feat: add new scaffold template"
   git commit -m "fix: correct output path for init command"
   ```

2. **Push to a branch and open a PR.** The Build workflow runs typecheck + build on every push.

3. **Merge to `main`.** semantic-release automatically determines the version, publishes to npm, and creates a GitHub release.
