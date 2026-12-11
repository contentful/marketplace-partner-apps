import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Compiled to .github/workflows/dist/ready-for-review/, so the workflow files sit two levels up.
const read = (file: string): string => readFileSync(join(__dirname, '..', '..', file), 'utf8');
const withoutComments = (text: string): string => text.replace(/#.*$/gm, '');

const command = read('ready-for-review.yml');
const welcome = read('ready-for-review-welcome.yml');

test('command workflow scopes concurrency to the job so skipped comments never enter the group', () => {
  assert.ok(!/^concurrency:/m.test(command), 'workflow-level concurrency would let an unrelated comment cancel a pending command');
  assert.match(command, /^ {4}concurrency:\n {6}group: ready-for-review-\$\{\{ github\.event\.issue\.number \}\}\n {6}cancel-in-progress: false/m);
});

test('command workflow job has a timeout', () => {
  assert.match(command, /^ {4}timeout-minutes: \d+/m);
});

test('neither workflow references the pull request head', () => {
  for (const [name, text] of [
    ['ready-for-review.yml', command],
    ['ready-for-review-welcome.yml', welcome],
  ]) {
    assert.ok(!/pull_request\.head|head\.(sha|ref|repo)/.test(withoutComments(text)), name);
  }
});

test('only the github-script step receives the Slack webhook secret', () => {
  const occurrences = withoutComments(command).match(/secrets\.SLACK_WEBHOOK_URL/g) ?? [];
  assert.equal(occurrences.length, 1);
  assert.ok(!/SLACK_WEBHOOK_URL/.test(withoutComments(welcome)));
});

test('command job only starts for comments written by the PR author', () => {
  assert.match(withoutComments(command), /github\.event\.comment\.user\.login == github\.event\.issue\.user\.login/);
});

test('inline YAML comments have two spaces before the #, as yamllint expects', () => {
  for (const [name, text] of [
    ['ready-for-review.yml', command],
    ['ready-for-review-welcome.yml', welcome],
  ]) {
    const offending = text.split('\n').filter((line) => /\S #/.test(line));
    assert.deepEqual(offending, [], name);
  }
});
