import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSlackPayload, changedApps, escapeSlack } from './slack';
import type { GateResult } from './types';

const clear: GateResult = { failed: [], awaitingApproval: [], pending: [] };

const base = {
  prTitle: 'feat(foo): add foo app []',
  prUrl: 'https://github.com/contentful/marketplace-partner-apps/pull/42',
  author: 'octocat',
  apps: ['foo'],
  note: '',
  gate: clear,
};

const serialize = (input: Parameters<typeof buildSlackPayload>[0]): string => JSON.stringify(buildSlackPayload(input));

test('escapeSlack neutralizes mentions, links and ampersands', () => {
  assert.equal(
    escapeSlack('<!channel> <@U123> <http://x|click> a&b'),
    '&lt;!channel&gt; &lt;@U123&gt; &lt;http://x|click&gt; a&amp;b'
  );
});

test('changedApps returns sorted unique app names under apps/', () => {
  assert.deepEqual(changedApps(['apps/foo/src/a.ts', 'apps/foo/b', 'apps/bar/c', 'README.md']), ['bar', 'foo']);
});

test('changedApps returns nothing when no app files changed', () => {
  assert.deepEqual(changedApps(['README.md', '.github/workflows/x.yml']), []);
});

test('fallback text includes the PR title and URL', () => {
  const { text } = buildSlackPayload(base);
  assert.ok(text.includes('feat(foo): add foo app []'));
  assert.ok(text.includes(base.prUrl));
});

test('all-clear status line', () => {
  assert.ok(serialize(base).includes('✅ GitHub checks passed; CircleCI apps-checks awaiting approval'));
});

test('awaiting-approval status line', () => {
  const json = serialize({ ...base, gate: { ...clear, awaitingApproval: ['Yamllint'] } });
  assert.ok(json.includes('⏳ GitHub workflow runs awaiting approval + CircleCI apps-checks awaiting approval'));
});

test('pending status line starts with the hourglass and is not the all-clear line', () => {
  const json = serialize({ ...base, gate: { ...clear, pending: ['Yamllint'] } });
  assert.ok(json.includes('⏳'));
  assert.ok(!json.includes('✅'));
});

test('payload links to the PR checks tab and lists author and apps', () => {
  const json = serialize({ ...base, apps: ['bar', 'foo'] });
  assert.ok(json.includes(`${base.prUrl}/checks`));
  assert.ok(json.includes('octocat'));
  assert.ok(json.includes('bar, foo'));
});

test('note is escaped, quoted and labelled as the contributor note', () => {
  const json = serialize({ ...base, note: '<!here>' });
  assert.ok(json.includes('&lt;!here&gt;'));
  assert.ok(!json.includes('<!here>'));
  assert.ok(json.includes("Contributor's note"));
  assert.ok(json.includes('> &lt;!here&gt;'));
});

test('empty note omits the note section', () => {
  assert.ok(!serialize(base).includes("Contributor's note"));
});

test('title, author and app names are escaped', () => {
  const json = serialize({ ...base, prTitle: '<!channel> hi', author: '<@U1>', apps: ['<!everyone>'] });
  assert.ok(!json.includes('<!channel>'));
  assert.ok(!json.includes('<@U1>'));
  assert.ok(!json.includes('<!everyone>'));
  assert.ok(json.includes('&lt;!channel&gt; hi'));
});
