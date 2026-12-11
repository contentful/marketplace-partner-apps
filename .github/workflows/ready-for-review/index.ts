import type { ValidatorOptions } from '../types';
import { createReviewApi } from './github-api';
import { handleReadyForReview, handleWelcome } from './handler';
import type { PostToSlack } from './types';

export type RunOptions = ValidatorOptions;

// The webhook URL is read from the environment only when a message is actually sent, so comments
// that are ignored never fail on a missing secret. The URL and error details are never logged.
function createSlackPoster({ ghCore }: Pick<RunOptions, 'ghCore'>): PostToSlack {
  return async (payload) => {
    const webhookUrl = process.env.SLACK_WEBHOOK_URL;
    if (!webhookUrl) {
      ghCore.setFailed('SLACK_WEBHOOK_URL is not set');
      return false;
    }
    ghCore.setSecret(webhookUrl);
    try {
      const response = await fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10_000),
      });
      return response.ok;
    } catch {
      return false;
    }
  };
}

export async function run({ github, ctx, ghCore }: RunOptions): Promise<void> {
  const { issue, comment } = ctx.payload;
  if (!issue || !comment) return;

  const api = createReviewApi(github, ctx.repo.owner, ctx.repo.repo);
  const result = await handleReadyForReview(api, createSlackPoster({ ghCore }), {
    prNumber: Number(issue.number),
    commentId: Number(comment.id),
    commenterLogin: String(comment.user?.login ?? ''),
    body: String(comment.body ?? ''),
  });

  ghCore.info(`ready-for-review: ${result}`);
  if (result === 'slack-failed') ghCore.setFailed('Posting to Slack failed');
}

export async function runWelcome({ github, ctx, ghCore }: RunOptions): Promise<void> {
  const pullRequest = ctx.payload.pull_request;
  if (!pullRequest) return;

  const api = createReviewApi(github, ctx.repo.owner, ctx.repo.repo);
  ghCore.info(`ready-for-review welcome: ${await handleWelcome(api, Number(pullRequest.number))}`);
}
