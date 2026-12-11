import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleReadyForReview, handleWelcome } from './handler';
import { DUPLICATE_REPLY, SLACK_FAILED_REPLY, WELCOME_MARKER, readyMarker } from './comments';
import type { ChecksSnapshot, CommentEvent, IssueCommentInfo, PullInfo, ReviewApi, SlackPayload } from './types';

interface Fixture {
  pull: Partial<PullInfo>;
  comments: IssueCommentInfo[];
  checks: ChecksSnapshot;
  paths: string[];
  slackOk: boolean;
}

function setup(overrides: Partial<Fixture> = {}) {
  const fixture: Fixture = {
    pull: {},
    comments: [],
    checks: { checkRuns: [], statuses: [], workflowRuns: [] },
    paths: ['apps/foo/src/index.ts'],
    slackOk: true,
    ...overrides,
  };
  const pull: PullInfo = {
    number: 42,
    state: 'open',
    draft: false,
    isFork: true,
    authorLogin: 'octocat',
    title: 'feat(foo): add foo app []',
    url: 'https://github.com/contentful/marketplace-partner-apps/pull/42',
    headSha: 'sha1',
    ...fixture.pull,
  };

  const created: string[] = [];
  const reactions: Array<{ commentId: number; content: string }> = [];
  const slackPayloads: SlackPayload[] = [];
  let apiCalls = 0;

  const api: ReviewApi = {
    getPull: async () => (apiCalls++, pull),
    listIssueComments: async () => (apiCalls++, fixture.comments),
    getChecks: async () => (apiCalls++, fixture.checks),
    listChangedPaths: async () => (apiCalls++, fixture.paths),
    createComment: async (_n, body) => {
      apiCalls++;
      created.push(body);
    },
    reactToComment: async (commentId, content) => {
      apiCalls++;
      reactions.push({ commentId, content });
    },
  };
  const postToSlack = async (payload: SlackPayload): Promise<boolean> => {
    slackPayloads.push(payload);
    return fixture.slackOk;
  };
  return { api, postToSlack, created, reactions, slackPayloads, calls: () => apiCalls };
}

const event = (overrides: Partial<CommentEvent> = {}): CommentEvent => ({
  prNumber: 42,
  commentId: 7,
  commenterLogin: 'octocat',
  body: '/ready-for-review',
  ...overrides,
});

test('ignores a comment without the command and touches nothing', async () => {
  const t = setup();
  assert.equal(await handleReadyForReview(t.api, t.postToSlack, event({ body: 'looks good' })), 'ignored');
  assert.equal(t.calls(), 0);
});

test('ignores comments by someone other than the PR author', async () => {
  const t = setup();
  assert.equal(await handleReadyForReview(t.api, t.postToSlack, event({ commenterLogin: 'maintainer' })), 'ignored');
  assert.equal(t.slackPayloads.length, 0);
  assert.equal(t.created.length, 0);
});

test('ignores closed, draft and non-fork PRs', async () => {
  for (const pull of [{ state: 'closed' as const }, { draft: true }, { isFork: false }]) {
    const t = setup({ pull });
    assert.equal(await handleReadyForReview(t.api, t.postToSlack, event()), 'ignored', JSON.stringify(pull));
    assert.equal(t.slackPayloads.length, 0);
    assert.equal(t.created.length, 0);
  }
});

test('duplicate for the same sha replies once and does not post to Slack', async () => {
  const t = setup({ comments: [{ body: `${readyMarker('sha1')}\nPosted`, userType: 'Bot' }] });
  assert.equal(await handleReadyForReview(t.api, t.postToSlack, event()), 'duplicate');
  assert.deepEqual(t.created, [DUPLICATE_REPLY]);
  assert.equal(t.slackPayloads.length, 0);
});

test('a marker for an older sha does not suppress a new post', async () => {
  const t = setup({ comments: [{ body: readyMarker('old-sha'), userType: 'Bot' }] });
  assert.equal(await handleReadyForReview(t.api, t.postToSlack, event()), 'posted');
  assert.equal(t.slackPayloads.length, 1);
});

test('a marker written by a non-bot user does not suppress the post', async () => {
  const t = setup({ comments: [{ body: readyMarker('sha1'), userType: 'User' }] });
  assert.equal(await handleReadyForReview(t.api, t.postToSlack, event()), 'posted');
});

test('a failed check blocks: reply names it, no Slack post, no marker', async () => {
  const t = setup({
    checks: {
      checkRuns: [{ id: 1, appSlug: 'github-actions', name: 'Yamllint', status: 'completed', conclusion: 'failure' }],
      statuses: [],
      workflowRuns: [],
    },
  });
  assert.equal(await handleReadyForReview(t.api, t.postToSlack, event()), 'blocked');
  assert.equal(t.slackPayloads.length, 0);
  assert.equal(t.created.length, 1);
  assert.ok(t.created[0].includes('Yamllint'));
  assert.ok(!t.created[0].includes('<!-- ready-for-review'));
  assert.equal(t.reactions.length, 0);
});

test('posted: one Slack message with note and apps, marker comment, eyes reaction', async () => {
  const t = setup();
  const result = await handleReadyForReview(t.api, t.postToSlack, event({ body: '/ready-for-review adds Foo' }));
  assert.equal(result, 'posted');
  assert.equal(t.slackPayloads.length, 1);
  const json = JSON.stringify(t.slackPayloads[0]);
  assert.ok(json.includes('adds Foo'));
  assert.ok(json.includes('foo'));
  assert.equal(t.created.length, 1);
  assert.ok(t.created[0].includes(readyMarker('sha1')));
  assert.ok(t.created[0].includes('Posted to the review channel.'));
  assert.ok(!t.created[0].includes("maintainer's approval"));
  assert.deepEqual(t.reactions, [{ commentId: 7, content: 'eyes' }]);
});

test('a held first-time-contributor run still posts and the reply mentions maintainer approval', async () => {
  const t = setup({
    checks: {
      checkRuns: [],
      statuses: [],
      workflowRuns: [{ name: 'Yamllint', status: 'completed', conclusion: 'action_required' }],
    },
  });
  assert.equal(await handleReadyForReview(t.api, t.postToSlack, event()), 'posted');
  assert.ok(t.created[0].includes("maintainer's approval"));
  assert.ok(JSON.stringify(t.slackPayloads[0]).includes('awaiting approval'));
});

test('slack-failed: tells the contributor to retry, writes no marker, no reaction', async () => {
  const t = setup({ slackOk: false });
  assert.equal(await handleReadyForReview(t.api, t.postToSlack, event()), 'slack-failed');
  assert.deepEqual(t.created, [SLACK_FAILED_REPLY]);
  assert.ok(!t.created[0].includes('<!-- ready-for-review'));
  assert.equal(t.reactions.length, 0);
});

test('after a slack failure the contributor can retry and post', async () => {
  const failing = setup({ slackOk: false });
  await handleReadyForReview(failing.api, failing.postToSlack, event());
  // the failure reply is a bot comment without a marker, so it must not count as "already notified"
  const retry = setup({ comments: [{ body: failing.created[0], userType: 'Bot' }] });
  assert.equal(await handleReadyForReview(retry.api, retry.postToSlack, event()), 'posted');
});

test('welcome posts once on a fork PR', async () => {
  const t = setup();
  assert.equal(await handleWelcome(t.api, 42), 'posted');
  assert.equal(t.created.length, 1);
  assert.ok(t.created[0].includes(WELCOME_MARKER));
  assert.ok(t.created[0].includes('/ready-for-review'));
});

test('welcome ignores same-repo PRs', async () => {
  const t = setup({ pull: { isFork: false } });
  assert.equal(await handleWelcome(t.api, 42), 'ignored');
  assert.equal(t.created.length, 0);
});

test('welcome does not repeat when a bot marker exists, but ignores a non-bot marker', async () => {
  const withBot = setup({ comments: [{ body: WELCOME_MARKER, userType: 'Bot' }] });
  assert.equal(await handleWelcome(withBot.api, 42), 'ignored');
  const withUser = setup({ comments: [{ body: WELCOME_MARKER, userType: 'User' }] });
  assert.equal(await handleWelcome(withUser.api, 42), 'posted');
});

test('welcome text asks for screenshots and test steps and uses the new greeting', async () => {
  const t = setup();
  await handleWelcome(t.api, 42);
  const body = t.created[0];
  assert.ok(body.startsWith('✨ Thanks for contributing!'));
  assert.ok(!body.includes('👋'));
  assert.ok(body.includes('💡 Screenshots and steps to test help us review faster. Please blur any tokens or IDs.'));
});
