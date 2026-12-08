import type { GateResult, SlackBlock, SlackPayload } from './types';

/**
 * Slack mrkdwn only treats &, < and > as special. Escaping them turns <!channel>,
 * <@U123> and <url|label> into literal text, so untrusted input cannot ping or hide links.
 */
export function escapeSlack(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function changedApps(paths: string[]): string[] {
  const names = new Set<string>();
  for (const path of paths) {
    const match = /^apps\/([^/]+)\//.exec(path);
    if (match) names.add(match[1]);
  }
  return [...names].sort();
}

const CIRCLECI_NOTE = 'CircleCI apps-checks awaiting approval';

function statusLine(gate: GateResult): string {
  if (gate.awaitingApproval.length > 0) {
    return `⏳ GitHub workflow runs awaiting approval + ${CIRCLECI_NOTE}`;
  }
  if (gate.pending.length > 0) {
    return `⏳ GitHub checks still running + ${CIRCLECI_NOTE}`;
  }
  return `✅ GitHub checks passed; ${CIRCLECI_NOTE}`;
}

export interface SlackMessageInput {
  prTitle: string;
  prUrl: string;
  author: string;
  apps: string[];
  note: string;
  gate: GateResult;
}

export function buildSlackPayload(input: SlackMessageInput): SlackPayload {
  const title = escapeSlack(input.prTitle);
  const apps = input.apps.length > 0 ? input.apps.map(escapeSlack).join(', ') : '—';

  const blocks: SlackBlock[] = [
    { type: 'section', text: { type: 'mrkdwn', text: `*Review requested:* <${input.prUrl}|${title}>` } },
    {
      type: 'section',
      text: { type: 'mrkdwn', text: `*Author:* ${escapeSlack(input.author)}\n*Apps:* ${apps}` },
    },
  ];

  const note = input.note.replace(/\s+/g, ' ').trim();
  if (note) {
    blocks.push({
      type: 'section',
      text: { type: 'mrkdwn', text: `*Contributor's note:*\n> ${escapeSlack(note)}` },
    });
  }

  blocks.push({
    type: 'context',
    elements: [{ type: 'mrkdwn', text: `${statusLine(input.gate)} · <${input.prUrl}/checks|View checks>` }],
  });

  return { text: `Review requested: ${title} (${input.prUrl})`, blocks };
}
