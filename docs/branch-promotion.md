# Branch promotion

Open feature pull requests against `dev`. Promote releases with a pull request
from this repository's `dev` branch into `master`. Do not merge feature
branches or fork branches directly into `master`.

## Enable the merge gate

1. Merge the branch-policy PR into `dev`, then open `dev` → `master`.
   The `Master promotion policy` workflow runs on the PR's test merge commit.
   Wait for the `promotion-master-source` job to succeed on this first PR.
2. In **Settings → Branches**, protect `master` (or use an active ruleset for
   `refs/heads/master`). Require a pull request, block force pushes and branch
   deletion, and disallow bypass (including administrators). Require the exact
   status check **`promotion-master-source`** with **GitHub Actions** as the
   expected source. Do not configure the workflow title as the check name.
   Keep the `dev` branch present and use a merge commit for promotions so
   future promotions retain shared ancestry.
3. Verify that the `dev` promotion passes. Verify that a non-`dev` branch and
   a fork's `dev` branch fail (or remain blocked while awaiting Actions
   approval). Use disposable PRs and close them without merging.

## What this does and does not enforce

The job reads only GitHub's event file. It checks the source branch and
repository ID and does not check out any code or pass credentials to a step.
Unlike a status manually posted to the source SHA, the `pull_request` job
reports on GitHub's test merge commit. Different source branches may point to
the same head SHA, so do not replace this with a head-commit status.

GitHub branch protection on a personal repository does not have an exact
PR-source allowlist. **This is a workflow-based guard, not a tamper-proof
allowlist.** GitHub loads `pull_request` workflows from the PR merge ref; a PR
that can modify the workflow or publish a sufficient check of the same name
from the same app may defeat the guard. A missing check blocks a merge but is
not proof that the normal policy ran. Restrict write access to trusted users,
and review all workflow changes carefully before promoting. For a strict
boundary, use an independently controlled integration that verifies the PR's
source and is the only actor permitted to update the protected branch (or use
an organization-level policy that protects the required workflow itself).
Administrators who can change repository rules can still remove enforcement.

See GitHub's [workflow event reference][events] and
[required status check troubleshooting][checks].

[events]: https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#pull_request
[checks]: https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/collaborating-on-repositories-with-code-quality-features/troubleshooting-required-status-checks
