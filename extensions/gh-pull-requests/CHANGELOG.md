# Changelog

## [0.2.0] - {PR_MERGE_DATE}

- Add **Approve and re-run checks…** for a blocked pull request someone else opened: approves
  it (after a confirmation), then re-runs the review workflow runs behind its checks. Once you
  approved the latest commit the button becomes **Re-run checks**. No new permissions.
- Offered only when GitHub says the pull request is blocked, you can write to the repository
  and a check is failing or missing; a blocked pull request with nothing to re-run gets plain
  **Approve…**, even when nobody requested your review.
- The confirmation names the workflows; **Re-run checks** asks first when it would re-run every
  run. Runs named "preview" no longer count as review runs; unfinished and over-30-day-old runs
  are skipped.
- A confirmation re-runs exactly the workflows it listed, in a text block under the question; if
  they differ when you confirm, nothing is approved or re-run.
- Your approval is no longer hidden by a later comment, and required checks from classic
  branch protection are listed when GitHub shows them.

## [0.1.1] - {PR_MERGE_DATE}

- Say the extension's scope (`app`): it is app-wide, so newer Ghostex lets you pin it on the sidebar's rail.

## [0.1.0] - {PR_MERGE_DATE}

- First release: the open pull requests of each Ghostex project's GitHub repository, grouped
  by project, and the ones elsewhere waiting on your review, with check status, in the
  sidebar and a side panel.
- Tap a pull request to see its checks and act on it: merge (squash) or approve after a
  confirmation, re-run failed checks, update a branch that is behind its base, or open it
  on GitHub.
