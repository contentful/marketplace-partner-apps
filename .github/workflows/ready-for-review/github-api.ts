import type { ValidatorOptions } from '../types';
import type { ChecksSnapshot, CommitStatusInfo, IssueCommentInfo, PullInfo, ReviewApi } from './types';

type GitHubClient = ValidatorOptions['github'];

export function createReviewApi(github: GitHubClient, owner: string, repo: string): ReviewApi {
  return {
    async getPull(n: number): Promise<PullInfo> {
      const { data } = await github.rest.pulls.get({ owner, repo, pull_number: n });
      return {
        number: data.number,
        state: data.state === 'open' ? 'open' : 'closed',
        draft: Boolean(data.draft),
        // A deleted fork leaves head.repo null; that is still an external PR.
        isFork: data.head.repo ? data.head.repo.full_name !== data.base.repo.full_name : true,
        authorLogin: data.user.login,
        title: data.title,
        url: data.html_url,
        headSha: data.head.sha,
      };
    },

    async listIssueComments(n: number): Promise<IssueCommentInfo[]> {
      const comments = await github.paginate(github.rest.issues.listComments, {
        owner,
        repo,
        issue_number: n,
        per_page: 100,
      });
      return comments.map((comment) => ({ body: comment.body ?? '', userType: comment.user?.type ?? '' }));
    },

    async getChecks(sha: string): Promise<ChecksSnapshot> {
      const checkRuns = await github.paginate(github.rest.checks.listForRef, {
        owner,
        repo,
        ref: sha,
        per_page: 100,
      });
      // The combined status already holds only the latest status per context.
      const { data: combined } = await github.rest.repos.getCombinedStatusForRef({
        owner,
        repo,
        ref: sha,
        per_page: 100,
      });
      const workflowRuns = await github.paginate(github.rest.actions.listWorkflowRunsForRepo, {
        owner,
        repo,
        head_sha: sha,
        per_page: 100,
      });

      return {
        checkRuns: checkRuns.map((check) => ({
          id: check.id,
          appSlug: check.app?.slug ?? '',
          name: check.name,
          status: check.status,
          conclusion: check.conclusion,
        })),
        statuses: combined.statuses.map(
          (status): CommitStatusInfo => ({
            context: status.context,
            state: status.state as CommitStatusInfo['state'],
          })
        ),
        workflowRuns: workflowRuns.map((workflowRun) => ({
          name: workflowRun.name ?? '',
          status: workflowRun.status,
          conclusion: workflowRun.conclusion,
        })),
      };
    },

    async listChangedPaths(n: number): Promise<string[]> {
      const files = await github.paginate(github.rest.pulls.listFiles, {
        owner,
        repo,
        pull_number: n,
        per_page: 100,
      });
      return files.map((file) => file.filename);
    },

    async createComment(n: number, body: string): Promise<void> {
      await github.rest.issues.createComment({ owner, repo, issue_number: n, body });
    },

    async reactToComment(commentId: number, content: 'eyes'): Promise<void> {
      await github.rest.reactions.createForIssueComment({ owner, repo, comment_id: commentId, content });
    },
  };
}
