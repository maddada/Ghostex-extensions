# GitHub Pull Requests

The open pull requests of every project you have in Ghostex, grouped by project, plus the
ones elsewhere waiting on your review. Each row shows the pull request's checks at a glance;
tap it to see every check and merge, approve or re-run it. Needs Ghostex 11.8 or newer.

## What it shows

- **One section per project:** every open pull request in the GitHub repository behind each
  Ghostex project (its `origin` remote), whoever opened it, including bots. Projects that
  share a repository, such as worktrees, share a section.
- **Waiting on your review:** open pull requests in other repositories where your review is
  requested.
- A dot per row: green when checks pass, red when one fails, yellow while they run or wait,
  grey when there are none (or every check was skipped). In a pull request's check list, a
  blue dot marks a run waiting for someone to approve a deployment.
- Check counts (`4 passed · 1 failed`) and a badge for drafts, conflicts, changes
  requested, blocked and approved.
- **Blocked:** GitHub won't merge the pull request yet because of the branch's rules, such
  as a required review, or a required check that never reported. A required check from the
  branch's rulesets that never reported is listed as **expected**. (Required checks from
  classic branch protection aren't listed, but GitHub still reports the pull request as
  blocked.)
- It refreshes every minute, or when you tap **Refresh**.

The panel opens from its own sidebar button and as a side panel.

## Actions

Tap a row (▸) to expand it. Under it you get every check, worst first (tap one to open it),
and these buttons:

- **Merge (squash)…**, when the pull request is not a draft, its checks pass and GitHub
  says it can merge. Otherwise the buttons say why it can't merge yet. It always squashes,
  so in a repository that doesn't allow squash merging, merge on GitHub instead.
- **Approve…**, for a pull request waiting on your review that you have not approved at its
  latest commit. Not offered for drafts.
- **Re-run failed checks**, when a GitHub Actions check failed: re-runs the failed jobs of
  the Actions runs behind the pull request's failing checks, and no other runs. Checks from
  other services, and failures past the first 100 checks, can't be re-run from here.
- **Update branch**, when GitHub reports the pull request's merge state as behind its base
  branch: merges the base branch into it, like GitHub's own Update branch button. It runs straight away, without a
  confirmation, and GitHub refuses it if the pull request has new commits since you saw it.
- **Open on GitHub**.

Right-click a row for the same actions as a menu.

Merge and approve ask you to confirm first: Confirm and Cancel replace that pull request's
buttons, under its row. The question goes away if you open another pull request or leave it
for two minutes. Before acting, the extension checks the pull
request again with GitHub: it must still be open, still be on the commit you saw, and (for a
merge) still be mergeable. Merging passes `--match-head-commit`, so GitHub refuses the merge
if someone pushed in the meantime. Confirm only acts on the pull request, commit and action
it was shown for. In a repository with a merge queue, GitHub adds the pull request to the
queue.

## Setup

1. Install the [GitHub CLI](https://cli.github.com) (`brew install gh` on a Mac).
2. Sign in: `gh auth login`.

There is nothing to configure in Ghostex. Merges and approvals are made as the account `gh`
is signed in to.

## Permissions

- `projects.read`: to find each project's folder, whose `origin` remote names its GitHub
  repository (read with `git remote get-url origin`; the URL itself is never shown or logged).
- `exec`: the extension's server runs `git` for those remotes, and the GitHub CLI (`gh`) for
  every read, merge, approval and re-run.
- `network`: through `gh`, it talks to the GitHub API.

The server process is not sandboxed. It never reads, stores or logs a GitHub token: `gh`
uses its own saved login. It only ever runs:

- `git remote get-url origin` in each project's folder;
- `gh api graphql` (a read-only query) and `gh api repos/<repo>/rules/branches/<branch>` (a
  read of the branch's rulesets, for blocked pull requests);
- `gh pr merge`, and `gh api --method POST repos/<repo>/pulls/<number>/reviews` (an
  approval pinned to the commit you saw), only after you confirm;
- `gh run rerun --failed`, for the runs behind the failing checks;
- `gh api --method PUT repos/<repo>/pulls/<number>/update-branch` (pinned to the commit you
  saw), when you tap Update branch.

## Limits

It reads the first 50 GitHub repositories of your projects, the 50 most recently updated
open pull requests of each, the 50 most recently updated pull requests waiting on your review,
and the first 100 checks of each pull request. When it reaches one of these limits, the panel
says so. A pull request with more than 100 checks takes its dot, and whether it can merge, from GitHub's
overall result for all of them.

Ghostex shows a panel of up to 64 KiB. When every pull request wouldn't fit, the panel shows
the same smaller number from each project, or, when not even one each fits, as many as fit in
order. It always keeps the one you expanded, and says how many it shows.

It lists required checks that never reported ("expected") only from the base branch's
rulesets. Checks required by classic branch protection aren't read, so a pull request they
block still shows as blocked, without those expected checks.

## Credits

The icon is Tabler Icons' `git-pull-request` (MIT licence, https://tabler.io/icons).

## Develop

The server is one dependency-free file, `src/server.mjs`. `dist/server.mjs` is a byte-for-byte
copy of it.

```sh
npm test         # node --test
npm run build    # copies src/server.mjs to dist/server.mjs
```

`ghostex extensions install-local <folder>` installs with no permissions, because only the
store's consent dialog grants them. Grant them yourself after a local install:

```sh
ghostex extensions state gh-pull-requests --set grantedPermissions=exec,network,projects.read
```
