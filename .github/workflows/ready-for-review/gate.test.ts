import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateGate } from './gate';
import type { ChecksSnapshot, CheckRunInfo } from './types';

const empty: ChecksSnapshot = { checkRuns: [], statuses: [], workflowRuns: [] };

let nextId = 1;
const run = (name: string, status: string, conclusion: string | null, appSlug = 'github-actions', id = nextId++): CheckRunInfo => ({
  id,
  appSlug,
  name,
  status,
  conclusion,
});

test('blocks on failed, cancelled and timed out check runs', () => {
  for (const conclusion of ['failure', 'cancelled', 'timed_out']) {
    const result = evaluateGate({ ...empty, checkRuns: [run('Yamllint', 'completed', conclusion)] });
    assert.deepEqual(result.failed, ['Yamllint'], conclusion);
  }
});

test('blocks on failure and error commit statuses', () => {
  for (const state of ['failure', 'error'] as const) {
    const result = evaluateGate({ ...empty, statuses: [{ context: 'some/status', state }] });
    assert.deepEqual(result.failed, ['some/status'], state);
  }
});

test('success, neutral and skipped are ok', () => {
  const result = evaluateGate({
    ...empty,
    checkRuns: ['success', 'neutral', 'skipped'].map((c) => run(`check-${c}`, 'completed', c)),
    statuses: [{ context: 'ok/status', state: 'success' }],
  });
  assert.deepEqual(result, { failed: [], awaitingApproval: [], pending: [] });
});

test('held workflow run does not block and is reported as awaiting approval', () => {
  const result = evaluateGate({
    ...empty,
    workflowRuns: [{ name: 'PR Title Check', status: 'completed', conclusion: 'action_required' }],
  });
  assert.deepEqual(result, { failed: [], awaitingApproval: ['PR Title Check'], pending: [] });
});

test('check run concluding action_required is awaiting approval, not failed', () => {
  const result = evaluateGate({ ...empty, checkRuns: [run('Yamllint', 'completed', 'action_required')] });
  assert.deepEqual(result, { failed: [], awaitingApproval: ['Yamllint'], pending: [] });
});

test('in-progress and queued check runs and pending statuses are pending, not failed', () => {
  const result = evaluateGate({
    ...empty,
    checkRuns: [run('A', 'in_progress', null), run('B', 'queued', null)],
    statuses: [{ context: 'C', state: 'pending' }],
  });
  assert.deepEqual(result, { failed: [], awaitingApproval: [], pending: ['A', 'B', 'C'] });
});

test('ignores CircleCI and New App Review entirely', () => {
  const result = evaluateGate({
    checkRuns: [
      run('ci/circleci: apps-checks', 'in_progress', null),
      run('ci/circleci: apps-checks', 'completed', 'failure'),
      run('New App Review', 'completed', 'failure'),
    ],
    statuses: [{ context: 'ci/circleci: apps-checks', state: 'pending' }],
    workflowRuns: [
      { name: 'New App Review', status: 'completed', conclusion: 'action_required' },
      { name: 'New App Review', status: 'completed', conclusion: 'failure' },
    ],
  });
  assert.deepEqual(result, { failed: [], awaitingApproval: [], pending: [] });
});

test('a failed check still blocks when CircleCI is also present', () => {
  const result = evaluateGate({
    ...empty,
    checkRuns: [run('Yamllint', 'completed', 'failure'), run('ci/circleci: apps-checks', 'in_progress', null)],
  });
  assert.deepEqual(result.failed, ['Yamllint']);
});

test('a later successful run of the same check supersedes an earlier failure', () => {
  // e.g. PR title fixed: the title-check workflow re-runs on "edited" and creates a second check run
  const result = evaluateGate({
    ...empty,
    checkRuns: [run('check-title', 'completed', 'failure', 'github-actions', 10), run('check-title', 'completed', 'success', 'github-actions', 20)],
  });
  assert.deepEqual(result, { failed: [], awaitingApproval: [], pending: [] });
});

test('a later failure of the same check still blocks even if an earlier run passed', () => {
  const result = evaluateGate({
    ...empty,
    checkRuns: [run('check-title', 'completed', 'success', 'github-actions', 10), run('check-title', 'completed', 'failure', 'github-actions', 20)],
  });
  assert.deepEqual(result.failed, ['check-title']);
});

test('an earlier in-progress run is superseded by a later completed one', () => {
  const result = evaluateGate({
    ...empty,
    checkRuns: [run('Yamllint', 'in_progress', null, 'github-actions', 10), run('Yamllint', 'completed', 'success', 'github-actions', 20)],
  });
  assert.deepEqual(result, { failed: [], awaitingApproval: [], pending: [] });
});

test('same-named checks from different apps are not merged', () => {
  const result = evaluateGate({
    ...empty,
    checkRuns: [run('Scan', 'completed', 'failure', 'app-a', 10), run('Scan', 'completed', 'success', 'app-b', 20)],
  });
  assert.deepEqual(result.failed, ['Scan']);
});

test('ignores the real CircleCI check run, identified by its app slug', () => {
  const result = evaluateGate({
    ...empty,
    checkRuns: [
      run('apps-ci-pipeline', 'completed', 'failure', 'circleci-checks'),
      run('apps-ci-pipeline', 'in_progress', null, 'circleci-checks'),
      run('apps-ci-pipeline', 'completed', 'action_required', 'circleci-checks'),
    ],
  });
  assert.deepEqual(result, { failed: [], awaitingApproval: [], pending: [] });
});
