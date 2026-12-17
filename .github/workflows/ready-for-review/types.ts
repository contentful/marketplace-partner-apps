export interface CheckRunInfo {
  id: number;
  appSlug: string;
  name: string;
  status: string;
  conclusion: string | null;
}

export interface CommitStatusInfo {
  context: string;
  state: 'success' | 'failure' | 'error' | 'pending';
}

export interface WorkflowRunInfo {
  name: string;
  status: string | null;
  conclusion: string | null;
}

export interface ChecksSnapshot {
  checkRuns: CheckRunInfo[];
  statuses: CommitStatusInfo[];
  workflowRuns: WorkflowRunInfo[];
}

export interface GateResult {
  failed: string[];
  awaitingApproval: string[];
  pending: string[];
}

export interface PullInfo {
  number: number;
  state: 'open' | 'closed';
  draft: boolean;
  isFork: boolean;
  authorLogin: string;
  title: string;
  url: string;
  headSha: string;
}

export interface IssueCommentInfo {
  body: string;
  userType: string;
}

export interface SlackText {
  type: 'mrkdwn' | 'plain_text';
  text: string;
}

export interface SlackBlock {
  type: string;
  text?: SlackText;
  elements?: SlackText[];
}

export interface SlackPayload {
  text: string;
  blocks: SlackBlock[];
}

export type PostToSlack = (payload: SlackPayload) => Promise<boolean>;

export interface ReviewApi {
  getPull(n: number): Promise<PullInfo>;
  listIssueComments(n: number): Promise<IssueCommentInfo[]>;
  getChecks(sha: string): Promise<ChecksSnapshot>;
  listChangedPaths(n: number): Promise<string[]>;
  createComment(n: number, body: string): Promise<void>;
  reactToComment(commentId: number, content: 'eyes'): Promise<void>;
}

export interface CommentEvent {
  prNumber: number;
  commentId: number;
  commenterLogin: string;
  body: string;
}
