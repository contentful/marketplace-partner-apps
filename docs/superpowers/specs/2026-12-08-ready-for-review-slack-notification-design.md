# `/ready-for-review` Slack notification — design

Status: draft, awaiting approval

## Intent and why
External contributors open PRs from forks. A maintainer must manually approve the
CircleCI `apps-checks` job (it uses the CMA token), and that approval is triggered
by the PR being posted to #prd-group-ecosystem-applied-ai. Today there is no signal
that tells the team a fork PR is ready. A contributor comments `/ready-for-review`
when they believe the PR is ready; if the GitHub Actions checks are green, a Slack
message prompts the team to review and approve CircleCI.

## Goals
- Contributor comment `/ready-for-review [note]` triggers a Slack post when the gate passes.
- Contributor gets clear feedback on the PR whether it posted or why not.
- One Slack message per head commit.

## Non-goals
- Gating on CircleCI `apps-checks` (it cannot have run yet; approval follows the Slack post).
- Slack threading / follow-up replies (incoming webhooks cannot thread).
- Self-declared priority levels.
- Notifying for same-repo (Contentful) PRs.

## Anti-goals
- Pinging the channel for PRs with failed checks.
- Any path where untrusted fork content can run code or trigger `@channel`/`@here`/user mentions.
- Leaking the webhook URL.

## Constraints
- GitHub Actions only for the new workflow; actions pinned by SHA like existing workflows.
- `issue_comment` runs from `main` with secrets. Never check out or execute fork code.
- Webhook stored as repo secret `SLACK_WEBHOOK_URL` (user adds it; never in repo or chat).
- PR title check requires a `[]` or `[TICKET-123]` token in PR titles/commit titles.
- Partner-app repo rules: minimal change, no versions bumped, no cross-app imports.

## Approaches considered
1. **Gate on GitHub Actions checks, stateless.** Comment reads check results on the head SHA,
   posts only if green, otherwise replies. Rejected as written: see "Known downside".
1b. **Block only on failed checks, stateless (chosen).** Same as 1, but checks that are
   pending or held for approval do not block; the Slack message flags them. Keeps the
   protection against pinging for failed PRs without the first-timer circularity.
2. Gate then wait: label + second workflow posts when checks finish. More moving parts.
3. No gate, show check status in the Slack message. Simplest but notifies for unready PRs.

Known downside of (1), confirmed by the user: the repo has "Require approval for first-time
contributors" enabled. A first-time contributor's `pull_request` workflows (PR Title Check,
Yamllint, New App Review) are held until a maintainer clicks "Approve and run workflows".
Only Validate PR title (`pull_request_target`) runs on its own. A strict gate would reply
"not ready" and never notify, yet the notification is what prompts the maintainer approval,
so first-timers could never pass. Hence (1b). Repeat partners (a merged PR before) are exempt
and see their checks run normally.

## Design
File: `.github/workflows/ready-for-review.yml`, trigger `issue_comment: created`.
Permissions: `contents: read`, `checks: read`, `statuses: read`, `pull-requests: write`.

1. **Filter:** comment is on a PR, commenter is the PR author, and some line of the body
   starts with `/ready-for-review`. Lines starting with `>` (quoted text, e.g. from GitHub's
   "Quote reply" on the welcome comment) are ignored. The note is the rest of that first
   matching line.
2. **Load PR:** skip if closed, draft, or head repo is not a fork.
3. **Dedupe:** if a bot comment containing `<!-- ready-for-review:<head-sha> -->` exists, add a
   reaction/short reply ("already posted for this commit") and stop.
4. **Gate (block only on real failures):** list check runs and commit statuses on the head
   SHA, excluding CircleCI (`ci/circleci: apps-checks`) and New App Review. Also list the
   Actions workflow runs for the head SHA; held first-time-contributor runs may have no check
   run and show as `conclusion: action_required`. Classify each remaining check:
   - failed: `failure`, `cancelled`, `timed_out` -> blocks
   - awaiting approval: workflow run `action_required` -> does not block
   - pending / not yet run: `queued`, `in_progress`, missing -> does not block
   - ok: `success`, `neutral`, `skipped`
5. **Blocked (any failed check):** reply on the PR listing the failed checks. No Slack post,
   no marker, so the contributor can fix and comment again.
6. **Otherwise:** POST to the webhook; if it returns 200, write the marker comment with a
   visible line and react 👀 to the trigger comment. If Slack fails, write no marker so the
   contributor can retry. The visible line depends on state:
   - all ok: "Posted to the review channel."
   - held or pending checks: "Posted to the review channel. Your first-time-contributor
     workflow runs need a maintainer's approval before they start."

**Optional note:** `/ready-for-review <note>`. First line only, max ~200 chars, escape `&`, `<`, `>`
(neutralizes `<!channel>`, `<!here>`, `<@user>`, and link tricks). Rendered as a quoted line labeled
as the contributor's note.

**Slack message contents:** PR title, link, author, changed app names (from the PR files list),
the optional note, and a status line so maintainers know what to approve, e.g.
`⏳ GitHub workflow runs awaiting approval + CircleCI apps-checks awaiting approval`
(or `✅ GitHub checks passed; CircleCI apps-checks awaiting approval`), with a link to the
PR's checks tab.

**Untrusted data handling:** PR title, author, note, file names pass through env vars and are
JSON-encoded; never interpolated into shell or `script:` strings.

## Welcome comment
File: `.github/workflows/ready-for-review-welcome.yml`, trigger `pull_request_target: opened`
(drafts included; the text says "when ready"). `pull_request_target` is required because a
`pull_request` run from a fork has a read-only token and cannot comment. It never checks out
or runs fork code. Permissions: `pull-requests: write` only. Fork PRs only; posts once per PR,
guarded by the hidden marker `<!-- ready-for-review-welcome -->`.

Wording (contributors post a fresh comment; GitHub has no threaded replies on PR comments):

> 👋 Thanks for contributing! When your PR is ready for review, comment `/ready-for-review`
> (optionally followed by a short note, e.g. `/ready-for-review adds the new Foo app`).
> We'll check that the automated checks pass, then notify the Contentful team. Comment again
> after pushing new commits to re-notify. See
> [Requesting a review](../blob/main/README.md#requesting-a-review) for details.

To verify on the first test fork PR: `pull_request_target` workflows are not held for
first-time-contributor approval.

## Docs and template updates
Contributors are told today only "a Contentful team member will review your PR soon"
(README, "Committing and updating your repo"). They need to know to comment
`/ready-for-review`. Three files change:

### README.md (primary place; contributors read this)
- In "Committing and updating your repo", replace "A Contentful team member will review
  your PR soon and let you know if any changes or clarifications are needed." with
  "When your PR is ready, request a review (see [Requesting a review](#requesting-a-review))."
- Add a new subsection `### Requesting a review` directly after that section's bullet list:
  - When your PR is ready, comment `/ready-for-review` on the PR. Optionally add a short note
    on the same line, e.g. `/ready-for-review adds the new Foo app, please check the manifest`.
    Only the first line is used, up to ~200 characters, and it is shown as plain text.
  - Only the PR author can trigger it, and only on PRs opened from a fork.
  - It notifies the Contentful team unless an automated GitHub check (PR title, YAML lint) has
    failed. If one has, the bot replies on the PR with what failed; fix it and comment again.
  - If this is your first contribution to the repo, GitHub holds your workflow runs until a
    maintainer approves them. That does not block the notification; the team is told and
    will approve them along with the CircleCI job.
  - After the team is notified, a maintainer reviews the PR and approves the CircleCI
    `apps-checks` build and test job. That job needs manual approval for fork PRs, so it will
    not run before you request a review.
  - One notification is sent per commit. If you push new commits, comment again to re-notify.
  - Do not paste secrets or private links in the note; the PR is public.

### .github/pull_request_template.md (reminder; contributors often delete comments, so README is primary)
Append a final section:

```
## Requesting a review

<!-- When this PR is ready, comment `/ready-for-review` (optionally followed by a short note) to notify the Contentful team. See "Requesting a review" in the README. -->
```

### CONTRIBUTING.md (maintainer-facing)
Under "Branching & PR Strategy", add: "External fork PRs are surfaced to the review channel
when the author comments `/ready-for-review` (`.github/workflows/ready-for-review.yml`).
Maintainers then approve the CircleCI `apps-checks` job." Also note that `SLACK_WEBHOOK_URL`
is the secret that workflow reads.

### Out of scope, flagged
`ARCHITECTURE.md` and `AGENTS.md` say CI is GitHub Actions only, but build and test run on
CircleCI (`.circleci/config.yml`). Not changed here; worth a separate fix.

## Calls I made (please check)
- "External contributor" = PR head repo is a fork.
- New App Review is excluded from the gate (slow, leaves its own comment).
- Post to Slack first, write the marker only on success (small double-post race accepted).
- No priority field.
- Pending and held checks do not block; only definite failures do (user approved this).
- Review instructions go in README (primary), PR template (reminder) and CONTRIBUTING (maintainers); see "Docs and template updates".
- Wording of the README section above is my draft, including the claim that the gate checks only PR title and YAML lint; adjust if the final gate differs.

## Left to the builder
- Exact check-run/status filtering and pagination.
- Wording of PR replies.
- Message layout (blocks vs plain mrkdwn text).

## Rollout
Add `SLACK_WEBHOOK_URL` repo secret, then merge. Commit title like
`ci: add ready-for-review slack notification []`. Verify first on a test fork PR.
