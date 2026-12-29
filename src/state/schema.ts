import { z } from "zod";

export const AutoFixStateSchema = z.object({
  sha: z.string().min(1),
  attempts: z.number().int().min(0),
  capNotifiedSha: z.string().min(1).optional(),
});
export type AutoFixState = z.infer<typeof AutoFixStateSchema>;

export const IssueStateSchema = z.object({
  plannerConversationId: z.string().min(1).optional(),
});
export type IssueState = z.infer<typeof IssueStateSchema>;

export const PullRequestStateSchema = z.object({
  implementerConversationId: z.string().min(1).optional(),
  worktreePath: z.string().min(1).optional(),
  branchName: z.string().min(1).optional(),
  issueNumber: z.number().int().positive().optional(),
  lastBotPushedSha: z.string().min(1).optional(),
  autoFix: AutoFixStateSchema.optional(),
  lastReviewedSha: z.string().min(1).optional(),
});
export type PullRequestState = z.infer<typeof PullRequestStateSchema>;

export const RepoStateSchema = z.object({
  commentWatermark: z.iso.datetime(),
  processedCommentIds: z.array(z.number().int().positive()).default([]),
  issues: z.record(z.string(), IssueStateSchema).default({}),
  pullRequests: z.record(z.string(), PullRequestStateSchema).default({}),
});
export type RepoState = z.infer<typeof RepoStateSchema>;

export const DispatcherStateSchema = z.object({
  version: z.literal(1).default(1),
  repos: z.record(z.string(), RepoStateSchema).default({}),
  botUserIds: z.record(z.string(), z.number().int().positive()).default({}),
  installationIds: z.record(z.string(), z.number().int().positive()).default({}),
});
export type DispatcherState = z.infer<typeof DispatcherStateSchema>;

export function createEmptyState(): DispatcherState {
  return {
    version: 1,
    repos: {},
    botUserIds: {},
    installationIds: {},
  };
}
