import type { CheckRunInfo, ChecksSnapshot, GateResult } from './types';

const FAILED_CONCLUSIONS = new Set(['failure', 'cancelled', 'timed_out']);
const OK_CONCLUSIONS = new Set(['success', 'neutral', 'skipped']);

// These can never have run yet (CircleCI waits on the approval this notification prompts)
// or are reported separately (New App Review), so they must not gate the notification.
// CircleCI reports a commit status (`ci/circleci: apps-checks`) and a check run
// (`apps-ci-pipeline`, app slug `circleci-checks`), so match on the app slug as well as the name.
const EXCLUDED_APP_SLUGS = new Set(['circleci-checks']);

function isExcluded(name: string, appSlug = ''): boolean {
  return EXCLUDED_APP_SLUGS.has(appSlug) || /circleci/i.test(name) || name === 'New App Review';
}

// Every Actions workflow run is its own check suite, so re-runs (e.g. a PR title edit) leave the
// old failed check run next to the new one. Only the newest run per app and name counts.
function latestCheckRuns(checkRuns: CheckRunInfo[]): CheckRunInfo[] {
  const latest = new Map<string, CheckRunInfo>();
  for (const check of checkRuns) {
    const key = `${check.appSlug}\u0000${check.name}`;
    const existing = latest.get(key);
    if (!existing || check.id > existing.id) latest.set(key, check);
  }
  return [...latest.values()];
}

/**
 * Only definite failures block. Held (action_required) and pending checks are reported
 * so the Slack message can flag them, but do not stop the notification.
 */
export function evaluateGate(snapshot: ChecksSnapshot): GateResult {
  const result: GateResult = { failed: [], awaitingApproval: [], pending: [] };

  for (const check of latestCheckRuns(snapshot.checkRuns)) {
    if (isExcluded(check.name, check.appSlug)) continue;
    if (check.status !== 'completed') {
      result.pending.push(check.name);
    } else if (check.conclusion === 'action_required') {
      result.awaitingApproval.push(check.name);
    } else if (check.conclusion && FAILED_CONCLUSIONS.has(check.conclusion)) {
      result.failed.push(check.name);
    } else if (!check.conclusion || !OK_CONCLUSIONS.has(check.conclusion)) {
      result.pending.push(check.name);
    }
  }

  for (const status of snapshot.statuses) {
    if (isExcluded(status.context)) continue;
    if (status.state === 'failure' || status.state === 'error') result.failed.push(status.context);
    else if (status.state === 'pending') result.pending.push(status.context);
  }

  for (const workflowRun of snapshot.workflowRuns) {
    if (isExcluded(workflowRun.name)) continue;
    if (workflowRun.conclusion === 'action_required' && !result.awaitingApproval.includes(workflowRun.name)) {
      result.awaitingApproval.push(workflowRun.name);
    }
  }

  return result;
}
