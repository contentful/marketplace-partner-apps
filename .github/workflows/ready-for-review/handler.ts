import { parseCommand } from './command';
import { DUPLICATE_REPLY, SLACK_FAILED_REPLY, WELCOME_BODY, WELCOME_MARKER, blockedReply, hasBotMarker, postedReply, readyMarker } from './comments';
import { evaluateGate } from './gate';
import { buildSlackPayload, changedApps } from './slack';
import type { CommentEvent, PostToSlack, ReviewApi } from './types';

export type ReadyForReviewResult = 'ignored' | 'duplicate' | 'blocked' | 'posted' | 'slack-failed';

export async function handleReadyForReview(api: ReviewApi, postToSlack: PostToSlack, event: CommentEvent): Promise<ReadyForReviewResult> {
  const command = parseCommand(event.body);
  if (!command) return 'ignored';

  const pull = await api.getPull(event.prNumber);
  if (pull.state !== 'open' || pull.draft || !pull.isFork || event.commenterLogin !== pull.authorLogin) {
    return 'ignored';
  }

  const marker = readyMarker(pull.headSha);
  const comments = await api.listIssueComments(event.prNumber);
  if (hasBotMarker(comments, marker)) {
    await api.createComment(event.prNumber, DUPLICATE_REPLY);
    return 'duplicate';
  }

  const gate = evaluateGate(await api.getChecks(pull.headSha));
  if (gate.failed.length > 0) {
    await api.createComment(event.prNumber, blockedReply(gate.failed));
    return 'blocked';
  }

  const apps = changedApps(await api.listChangedPaths(event.prNumber));
  const posted = await postToSlack(
    buildSlackPayload({
      prTitle: pull.title,
      prUrl: pull.url,
      author: pull.authorLogin,
      apps,
      note: command.note,
      gate,
    })
  );
  if (!posted) {
    await api.createComment(event.prNumber, SLACK_FAILED_REPLY);
    return 'slack-failed';
  }

  await api.createComment(event.prNumber, postedReply(gate, marker));
  await api.reactToComment(event.commentId, 'eyes');
  return 'posted';
}

export async function handleWelcome(api: ReviewApi, prNumber: number): Promise<'posted' | 'ignored'> {
  const pull = await api.getPull(prNumber);
  if (!pull.isFork) return 'ignored';

  const comments = await api.listIssueComments(prNumber);
  if (hasBotMarker(comments, WELCOME_MARKER)) return 'ignored';

  await api.createComment(prNumber, WELCOME_BODY);
  return 'posted';
}
