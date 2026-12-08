# `/ready-for-review` Slack Notification Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A fork-PR author comments `/ready-for-review [note]`; unless a GitHub check has failed, a Slack message is posted via incoming webhook and the PR gets a marker comment. A welcome comment tells contributors about the command when their PR opens.

**Architecture:** Pure, unit-tested TypeScript modules (command parsing, gate, Slack payload, orchestration over an injected `ReviewApi`) live in `.github/workflows/ready-for-review/`. They are compiled by the repo's existing `tsc --project .github/workflows/tsconfig.json` step and invoked from two workflows through `actions/github-script`, the same pattern as `new-app-review`. Tests use Node's built-in `node:test` (no new dependency).

**Tech Stack:** TypeScript (strict, commonjs), `node:test`, `@actions/github` types, GitHub Actions, Slack incoming webhook.

**Spec:** `docs/superpowers/specs/2026-12-08-ready-for-review-slack-notification-design.md`

## Global Constraints

- GitHub Actions only; every `uses:` pinned by SHA. Reuse the pins already in `.github/workflows/new-app-review.yml` (`actions/checkout`, `actions/setup-node`, `actions/github-script`).
- Never check out or execute fork code. `issue_comment` and `pull_request_target` check out the default branch only.
- Webhook is read only from `secrets.SLACK_WEBHOOK_URL`, passed as an env var. Never log or interpolate it. The user adds the secret; never put it in the repo.
- Untrusted text (PR title, author, note, file names) is data: JSON-encoded, never interpolated into shell or `script:` strings.
- Command: `/ready-for-review` at the start of a non-quoted line; note = rest of that first matching line, max 200 chars, escape `&`, `<`, `>` for Slack.
- Marker comment: `<!-- ready-for-review:<head-sha> -->`; welcome marker: `<!-- ready-for-review-welcome -->`. Only bot-authored comments count.
- Gate excludes CircleCI (`ci/circleci: apps-checks`) and New App Review; only `failure`/`cancelled`/`timed_out`/`error` block.
- No `any`. Node 20 in CI. No version bumps. Commit messages are Conventional Commits and end with `[]` on the subject (repo convention) plus the `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>` trailer.
- Eligible PR: open, not draft, head repo is a fork, commenter is the PR author.

## Review Focus

- A quote-reply (`> ... /ready-for-review ...`) with the command only inside quoted lines must not trigger. (Task 1)
- A note containing `<!channel>`, `<@U123>`, `<http://x|click>` or `&` shows as literal text and pings nobody. (Task 3)
- A check that is `action_required`, pending, CircleCI, or New App Review must not block; a `failure` must. (Task 2)
- Comment by a non-author, on a closed/draft/non-fork PR, or on a plain issue is silently ignored. (Task 4)
- Slack returning non-2xx writes no marker (contributor can retry); a marker from a non-bot user does not suppress. (Task 4)

## File Structure

All under `.github/workflows/ready-for-review/` unless noted. Each test file sits next to its module as `<name>.test.ts`.

- `types.ts`: shared interfaces only.
- `command.ts`: parse the comment body.
- `gate.ts`: classify checks.
- `slack.ts`: escaping, changed apps, payload.
- `comments.ts`: marker helpers and reply texts.
- `handler.ts`: `handleReadyForReview`, `handleWelcome` (orchestration over `ReviewApi`).
- `github-api.ts`: Octokit-backed `ReviewApi`.
- `index.ts`: `run`, `runWelcome` entry points for github-script.
- `.github/workflows/ready-for-review.yml`, `.github/workflows/ready-for-review-welcome.yml`.
- Modify: `package.json` (script), `README.md`, `.github/pull_request_template.md`, `CONTRIBUTING.md`.

---

### Task 1: Test harness, shared types, command parsing

**Files:**
- Create: `.github/workflows/ready-for-review/types.ts`, `command.ts`, `command.test.ts`
- Modify: `package.json` (add script)

**Interfaces:**
- Produces (`types.ts`):
  - `CheckRunInfo { name: string; status: string; conclusion: string | null }`
  - `CommitStatusInfo { context: string; state: 'success' | 'failure' | 'error' | 'pending' }`
  - `WorkflowRunInfo { name: string; status: string | null; conclusion: string | null }`
  - `ChecksSnapshot { checkRuns: CheckRunInfo[]; statuses: CommitStatusInfo[]; workflowRuns: WorkflowRunInfo[] }`
  - `GateResult { failed: string[]; awaitingApproval: string[]; pending: string[] }`
  - `PullInfo { number: number; state: 'open' | 'closed'; draft: boolean; isFork: boolean; authorLogin: string; title: string; url: string; headSha: string }`
  - `IssueCommentInfo { body: string; userType: string }`
  - `SlackBlock { type: string; text?: { type: 'mrkdwn' | 'plain_text'; text: string }; elements?: SlackBlock['text'][] }`; `SlackPayload { text: string; blocks: SlackBlock[] }`; `PostToSlack = (payload: SlackPayload) => Promise<boolean>`
  - `ReviewApi { getPull(n: number): Promise<PullInfo>; listIssueComments(n: number): Promise<IssueCommentInfo[]>; getChecks(sha: string): Promise<ChecksSnapshot>; listChangedPaths(n: number): Promise<string[]>; createComment(n: number, body: string): Promise<void>; reactToComment(commentId: number, content: 'eyes'): Promise<void> }`
  - `CommentEvent { prNumber: number; commentId: number; commenterLogin: string; body: string }`
- Produces (`command.ts`): `parseCommand(body: string): { note: string } | null`, `MAX_NOTE_LENGTH = 200`.

- [ ] **Step 1: Add root script** `"test:workflows": "tsc --project .github/workflows/tsconfig.json && node --test .github/workflows/dist/ready-for-review/*.test.js"` to `package.json`. Run `npm ci` at the repo root so `typescript` and `@types/node` are available.
- [ ] **Step 2: Create `types.ts`** with the interfaces above.
- [ ] **Step 3: Write failing tests** in `command.test.ts` (`node:test`, `node:assert/strict`):
  - `parseCommand('/ready-for-review')` → `{ note: '' }`
  - `parseCommand('/ready-for-review adds Foo app')` → `{ note: 'adds Foo app' }`
  - `parseCommand('hello\n/ready-for-review x\nmore')` → `{ note: 'x' }`
  - `parseCommand('> /ready-for-review\nthanks')` → `null`; `parseCommand('/ready-for-reviewer')` → `null`; `parseCommand('please /ready-for-review')` → `null`
  - note of 300 chars → length 200
- [ ] **Step 4: Run** `npm run test:workflows`. Expected: FAIL (`command` module missing).
- [ ] **Step 5: Implement `parseCommand`** in `command.ts`: split on `\r?\n`, skip lines whose trimmed-start begins with `>`, match first line starting with `/ready-for-review` followed by end or whitespace, trim the remainder, cap at `MAX_NOTE_LENGTH`.
- [ ] **Step 6: Run** `npm run test:workflows`. Expected: PASS.
- [ ] **Step 7: Commit** (also add the design doc and this plan):
  `git add package.json .github/workflows/ready-for-review docs/superpowers && git commit -m "ci: add ready-for-review command parsing []"`

### Task 2: Gate evaluation

**Files:** Create `gate.ts`, `gate.test.ts`

**Interfaces:**
- Consumes: `ChecksSnapshot`, `GateResult` (Task 1).
- Produces: `evaluateGate(snapshot: ChecksSnapshot): GateResult`.

- [ ] **Step 1: Write failing tests** (names → expected):
  - `blocks on failed check run`: `{name:'Yamllint',status:'completed',conclusion:'failure'}` → `failed: ['Yamllint']`; same for `cancelled`, `timed_out`; status `state:'error'`/`'failure'` → failed
  - `success, neutral, skipped are ok`: all three → all arrays empty
  - `held workflow run does not block`: `{name:'Yamllint Github Actions'... conclusion:'action_required'}` → `awaitingApproval` contains it, `failed` empty
  - `in-progress or queued is pending, not failed`
  - `ignores CircleCI and New App Review`: check run `ci/circleci: apps-checks` pending/failed, status context `ci/circleci: apps-checks` pending, workflow run `New App Review` `action_required`/`failure` → all arrays empty
- [ ] **Step 2: Run** `npm run test:workflows`. Expected: FAIL.
- [ ] **Step 3: Implement `evaluateGate`.** Exclusion: case-insensitive match on `circleci` or exactly `New App Review`. Workflow runs only contribute `awaitingApproval` (for `action_required`); other states come from check runs and statuses.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `ci: add ready-for-review gate evaluation []`

### Task 3: Slack payload

**Files:** Create `slack.ts`, `slack.test.ts`

**Interfaces:**
- Consumes: `GateResult`, `SlackPayload` (Task 1).
- Produces: `escapeSlack(text: string): string`; `changedApps(paths: string[]): string[]` (sorted, unique `apps/<name>` names); `buildSlackPayload(input: { prTitle: string; prUrl: string; author: string; apps: string[]; note: string; gate: GateResult }): SlackPayload`.

- [ ] **Step 1: Write failing tests:**
  - `escapeSlack('<!channel> <@U123> <http://x|click> a&b')` → `'&lt;!channel&gt; &lt;@U123&gt; &lt;http://x|click&gt; a&amp;b'`
  - `changedApps(['apps/foo/src/a.ts','apps/foo/b','apps/bar/c','README.md'])` → `['bar','foo']`
  - payload with `gate` all empty: `text` includes PR title and URL; some block text contains `✅ GitHub checks passed; CircleCI apps-checks awaiting approval`
  - payload with `awaitingApproval: ['Yamllint']`: contains `⏳ GitHub workflow runs awaiting approval + CircleCI apps-checks awaiting approval`
  - payload with `note: '<!here>'`: serialized payload contains `&lt;!here&gt;` and never `<!here>`; note is shown as a quoted line labelled as the contributor's note; empty note omits that line
  - title containing `<!channel>` is escaped in the payload
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** the three functions. Message: PR title as a link (`<url|escaped title>`; the URL itself is not escaped), author, comma-joined apps, optional quoted note, status line, and a link to `<prUrl>/checks`. Pending-but-not-held wording is your call; keep the ⏳ prefix.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `ci: add ready-for-review slack payload []`

### Task 4: Handler orchestration

**Files:** Create `comments.ts`, `handler.ts`, `handler.test.ts`

**Interfaces:**
- Consumes: everything from Tasks 1 to 3.
- Produces (`comments.ts`): `readyMarker(sha: string): string`; `WELCOME_MARKER: string`; `hasBotMarker(comments: IssueCommentInfo[], marker: string): boolean` (only `userType === 'Bot'`); `blockedReply(failed: string[]): string`; `postedReply(gate: GateResult, marker: string): string`; `DUPLICATE_REPLY: string`; `WELCOME_BODY: string`.
- Produces (`handler.ts`): `handleReadyForReview(api: ReviewApi, postToSlack: PostToSlack, event: CommentEvent): Promise<'ignored' | 'duplicate' | 'blocked' | 'posted' | 'slack-failed'>`; `handleWelcome(api: ReviewApi, prNumber: number): Promise<'posted' | 'ignored'>`.

Behavior of `handleReadyForReview`, in order: `parseCommand` null → `ignored`; `getPull`, then closed, draft, non-fork, or commenter ≠ author → `ignored`; bot marker for head SHA exists → reply `DUPLICATE_REPLY`, `duplicate`; `evaluateGate(getChecks)` has `failed` → reply `blockedReply`, `blocked`; `postToSlack(buildSlackPayload(...))` false → `slack-failed` with no comment; else `createComment(postedReply(...))`, `reactToComment(commentId,'eyes')`, `posted`. `postedReply` text: all ok → "Posted to the review channel."; any `awaitingApproval` or `pending` → "Posted to the review channel. Your first-time-contributor workflow runs need a maintainer's approval before they start." `handleWelcome`: fork PR and no bot `WELCOME_MARKER` comment → `createComment(WELCOME_BODY)`. `WELCOME_BODY` is the spec's welcome wording with the absolute URL `https://github.com/contentful/marketplace-partner-apps/blob/main/README.md#requesting-a-review` and ends with `WELCOME_MARKER`.

- [ ] **Step 1: Write failing tests** against a fake `ReviewApi` recording calls and a stub `PostToSlack`:
  - `ignores non-command comment` (no api calls beyond none)
  - `ignores non-author, closed, draft, non-fork` (each → `ignored`, Slack not called)
  - `duplicate for same sha replies once and does not post`; `new sha posts again`
  - `marker from non-bot user does not suppress`
  - `failed check blocks: reply lists check, Slack not called, no marker`
  - `posted: Slack called once, comment contains readyMarker(sha), reaction eyes added`
  - `held run posts and reply mentions maintainer approval`
  - `slack-failed: createComment not called`
  - `handleWelcome posts once on fork PR, ignores same-repo PR, ignores when marker exists`
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** `comments.ts` and `handler.ts` per the behavior above.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `ci: add ready-for-review handler []`

### Task 5: GitHub adapter and command workflow

**Files:**
- Create: `github-api.ts`, `index.ts`, `.github/workflows/ready-for-review.yml`

**Interfaces:**
- Consumes: `ReviewApi`, `handleReadyForReview`, `handleWelcome`.
- Produces: `createReviewApi(github: InstanceType<typeof GitHub>, owner: string, repo: string): ReviewApi` (paginate lists; `getChecks` merges `checks.listForRef`, `repos.getCombinedStatusForRef`, `actions.listWorkflowRunsForRepo({ head_sha })`; `isFork` from `head.repo?.fork` or `head.repo?.full_name !== base.repo.full_name`); `run(options: { github; ctx; ghCore }): Promise<void>`; `runWelcome(options): Promise<void>`. Types come from `../types` `ValidatorOptions` shape (`@actions/github`).

- [ ] **Step 1: Implement `github-api.ts`.** No unit test; correctness is covered by the Task 8 fork test.
- [ ] **Step 2: Implement `index.ts`.** `run` builds `CommentEvent` from `ctx.payload` (`issue.number`, `comment.id`, `comment.user.login`, `comment.body`), a `PostToSlack` using global `fetch` to `process.env.SLACK_WEBHOOK_URL` (POST JSON; return `response.ok`; catch network errors → `false`; call `ghCore.setSecret` on the URL first), and calls `handleReadyForReview`; `ghCore.setFailed` on `slack-failed`. `runWelcome` calls `handleWelcome(api, ctx.payload.pull_request.number)`.
- [ ] **Step 3: Write `ready-for-review.yml`:** `on: issue_comment: types: [created]`; `permissions: contents: read, checks: read, statuses: read, actions: read, pull-requests: write, issues: write`; `concurrency: group: ready-for-review-${{ github.event.issue.number }}`, `cancel-in-progress: false`; job `if: github.event.issue.pull_request && contains(github.event.comment.body, '/ready-for-review')`; steps: checkout (default branch, pinned), setup-node 20 with npm cache, `npm ci`, `npx tsc --project .github/workflows/tsconfig.json`, github-script (pinned) requiring `./.github/workflows/dist/ready-for-review/index` and calling `run({ github, ctx: context, ghCore: core })` with `env: SLACK_WEBHOOK_URL: ${{ secrets.SLACK_WEBHOOK_URL }}`.
- [ ] **Step 4: Verify** `npm run test:workflows` (compiles all, tests still PASS) and `yamllint .github/workflows/ready-for-review.yml -c .yamllint.yaml` (or `npx prettier --check` if yamllint is not installed). Expected: no errors.
- [ ] **Step 5: Commit** `ci: add ready-for-review workflow []`

### Task 6: Welcome workflow

**Files:** Create `.github/workflows/ready-for-review-welcome.yml`

- [ ] **Step 1: Write the workflow:** `on: pull_request_target: types: [opened]`, `branches: [main]`; `permissions: contents: read, pull-requests: write`; checkout default branch (pull_request_target already checks out base; do not set `ref` to the PR head), setup-node, `npm ci`, tsc, github-script calling `runWelcome`. Add a comment in the YAML: never check out PR head here.
- [ ] **Step 2: Verify** yamllint/prettier as in Task 5. Expected: no errors.
- [ ] **Step 3: Commit** `ci: add ready-for-review welcome comment []`

### Task 7: Docs and template

**Files:** Modify `README.md`, `.github/pull_request_template.md`, `CONTRIBUTING.md`

- [ ] **Step 1: README.** In "Committing and updating your repo", replace "A Contentful team member will review your PR soon and let you know if any changes or clarifications are needed." with a pointer to `[Requesting a review](#requesting-a-review)`. Add `### Requesting a review` after that section's bullet list using the spec's "Docs and template updates" bullets (command and note, PR author and forks only, notified unless a check failed, first-time-contributor held workflows do not block, CircleCI approval comes after, comment again after new commits, no secrets in the note). Correct the stale parenthetical to match the final gate.
- [ ] **Step 2: PR template.** Append the `## Requesting a review` section with the HTML-comment reminder from the spec.
- [ ] **Step 3: CONTRIBUTING.** Add the maintainer-facing line under "Branching & PR Strategy" naming `.github/workflows/ready-for-review.yml` and the `SLACK_WEBHOOK_URL` secret.
- [ ] **Step 4: Verify** `npx prettier --check README.md CONTRIBUTING.md '.github/workflows/ready-for-review/*.ts'`. Expected: all files pass (run `--write` and re-check if not).
- [ ] **Step 5: Commit** `docs: document requesting a review []`

### Task 8: Rollout verification (manual, needs the user)

- [ ] **Step 1:** The user adds the repo secret `SLACK_WEBHOOK_URL`. Do not read or print it.
- [ ] **Step 2:** From a fork, open a test PR titled with a valid Conventional Commit plus `[]`. Expected: welcome comment appears once; it does not repeat on pushes or edits.
- [ ] **Step 3:** Comment `/ready-for-review test note` as the PR author. Expected: one Slack message (note escaped, status line shown), a 👀 reaction, and a marker comment. Comment again: expected "already posted" reply and no second Slack message.
- [ ] **Step 4:** Push a commit and comment again: expected a second Slack message. Comment as a different user: expected nothing.
- [ ] **Step 5:** Confirm with a first-time-contributor account (or note that it was not tested) that held workflows still allow the post and the Slack status line shows awaiting approval.
- [ ] **Step 6:** Open the final PR with a title like `ci: add ready-for-review slack notification []`.
