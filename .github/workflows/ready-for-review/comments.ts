import type { GateResult, IssueCommentInfo } from './types';

export const WELCOME_MARKER = '<!-- ready-for-review-welcome -->';

export function readyMarker(sha: string): string {
  return `<!-- ready-for-review:${sha} -->`;
}

/** Only bot-authored comments count, so a contributor cannot forge a marker to suppress notifications. */
export function hasBotMarker(comments: IssueCommentInfo[], marker: string): boolean {
  return comments.some((comment) => comment.userType === 'Bot' && comment.body.includes(marker));
}

export const DUPLICATE_REPLY = 'The review channel was already notified for this commit. Push new commits and comment `/ready-for-review` again to re-notify.';

// Deliberately carries no marker, so the contributor can simply comment again.
export const SLACK_FAILED_REPLY = "We couldn't notify the team just now. Please comment `/ready-for-review` again in a few minutes.";

export function blockedReply(failed: string[]): string {
  const list = failed.map((name) => `- \`${name}\``).join('\n');
  return ['Not posted to the review channel yet: these checks failed.', '', list, '', 'Please fix them, then comment `/ready-for-review` again.'].join('\n');
}

export function postedReply(gate: GateResult, marker: string): string {
  const needsApproval = gate.awaitingApproval.length > 0 || gate.pending.length > 0;
  const visible = needsApproval
    ? "Posted to the review channel. Your first-time-contributor workflow runs need a maintainer's approval before they start."
    : 'Posted to the review channel.';
  return `${marker}\n${visible}`;
}

export const WELCOME_BODY = [
  '✨ Thanks for contributing! When your PR is ready for review, comment `/ready-for-review` (optionally followed by a short note, e.g. `/ready-for-review adds the new Foo app`).',
  '💡 Screenshots and steps to test help us review faster. Please blur any tokens or IDs.',
  "We'll check that the automated checks pass, then notify the Contentful team. Comment again after pushing new commits to re-notify.",
  'See [Requesting a review](https://github.com/contentful/marketplace-partner-apps/blob/main/README.md#requesting-a-review) for details.',
  '',
  WELCOME_MARKER,
].join('\n\n');
