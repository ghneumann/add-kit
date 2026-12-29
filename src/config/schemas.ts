import { z } from "zod";
import { DEFAULT_AGY_BINARY, DEFAULT_STATE_PATH } from "./paths.js";

export const DispatchedRoleSchema = z.enum(["planner", "implementer", "reviewer"]);
export type DispatchedRole = z.infer<typeof DispatchedRoleSchema>;

export const RepoSlugSchema = z.string().regex(/^[^/\s]+\/[^/\s]+$/, "Expected owner/repo format");

export const DurationStringSchema = z
  .string()
  .regex(/^\d+(s|m|h)$/, "Expected duration like 30s, 10m, or 1h");

export function parseDurationMs(duration: string): number {
  const match = duration.match(/^(\d+)(s|m|h)$/);
  if (!match?.[1] || !match[2]) {
    throw new Error(`Invalid duration string: "${duration}" (expected e.g. 30s, 10m, 1h)`);
  }
  const value = Number.parseInt(match[1], 10);
  const unit = match[2];
  if (unit === "s") {
    return value * 1_000;
  }
  if (unit === "m") {
    return value * 60_000;
  }
  return value * 3_600_000;
}

export function parseRepoSlug(slug: string): { owner: string; repo: string } {
  const parsed = RepoSlugSchema.parse(slug);
  const parts = parsed.split("/");
  const owner = parts[0];
  const repo = parts[1];
  if (!owner || !repo) {
    throw new Error(`Invalid repository slug: "${slug}"`);
  }
  return { owner, repo };
}

export const GitHubAppConfigSchema = z.object({
  appId: z.number().int().positive(),
  slug: z
    .string()
    .trim()
    .min(1)
    .refine((slug) => !slug.endsWith("[bot]"), "Provide bare app slug without [bot]"),
  privateKeyPath: z.string().min(1),
});
export type GitHubAppConfig = z.infer<typeof GitHubAppConfigSchema>;

export const LocalRepoConfigSchema = z.object({
  slug: RepoSlugSchema,
  localPath: z.string().min(1),
  worktreesDir: z.string().min(1),
  defaultBranch: z.string().min(1).optional(),
  antigravityProject: z.string().trim().min(1).optional(),
  autoReviewOnCiGreen: z.boolean().optional(),
  autoFixOnCiFailure: z.boolean().optional(),
  maxAutoFixAttempts: z.number().int().min(0).optional(),
});
export type LocalRepoConfig = z.infer<typeof LocalRepoConfigSchema>;

export const LocalConfigSchema = z
  .object({
    pollIntervalSeconds: z.number().int().min(5).default(15),
    maxConcurrentJobs: z.number().int().min(1).default(2),
    statePath: z.string().min(1).default(DEFAULT_STATE_PATH),
    agyBinary: z.string().min(1).default(DEFAULT_AGY_BINARY),
    allowedActors: z.array(z.string().trim().min(1)).min(1),
    apps: z.object({
      planner: GitHubAppConfigSchema,
      implementer: GitHubAppConfigSchema,
      reviewer: GitHubAppConfigSchema,
    }),
    repos: z.array(LocalRepoConfigSchema),
  })
  .superRefine((config, ctx) => {
    const seen = new Set<string>();
    for (let i = 0; i < config.repos.length; i += 1) {
      const repo = config.repos[i];
      if (!repo) {
        continue;
      }
      const key = repo.slug.toLowerCase();
      if (seen.has(key)) {
        ctx.addIssue({
          code: "custom",
          path: ["repos", i, "slug"],
          message: `Duplicate repository slug: "${repo.slug}"`,
        });
      }
      seen.add(key);
    }
  });
export type LocalConfig = z.infer<typeof LocalConfigSchema>;

const DEFAULT_MODELS = {
  planner: "gemini-4-neon-high",
  implementer: "gemini-pro-orchestrator-neon",
  reviewer: "gemini-4-neon-high",
} as const;

const DEFAULT_TIMEOUTS = {
  planner: "10m",
  implementer: "25m",
  reviewer: "10m",
} as const;

export const RepoConfigSchema = z.object({
  models: z
    .object({
      planner: z.string().min(1).default(DEFAULT_MODELS.planner),
      implementer: z.string().min(1).default(DEFAULT_MODELS.implementer),
      reviewer: z.string().min(1).default(DEFAULT_MODELS.reviewer),
    })
    .default(DEFAULT_MODELS),
  timeouts: z
    .object({
      planner: DurationStringSchema.default(DEFAULT_TIMEOUTS.planner),
      implementer: DurationStringSchema.default(DEFAULT_TIMEOUTS.implementer),
      reviewer: DurationStringSchema.default(DEFAULT_TIMEOUTS.reviewer),
    })
    .default(DEFAULT_TIMEOUTS),
  setup: z.array(z.string().min(1)).default([]),
  verification: z.array(z.string().min(1)).default([]),
  ciCheckName: z.string().min(1).default("ci"),
  requiredReviewCheckName: z.string().min(1).default("agent-review"),
  coAuthorTrailer: z
    .string()
    .min(1)
    .default("Co-authored-by: Antigravity <antigravity@google.com>"),
  autoReviewOnCiGreen: z.boolean().default(false),
  autoFixOnCiFailure: z.boolean().default(false),
  maxAutoFixAttempts: z.number().int().min(0).default(2),
});
export type RepoConfig = z.infer<typeof RepoConfigSchema>;

export interface EffectiveAutoTriggers {
  autoReviewOnCiGreen: boolean;
  autoFixOnCiFailure: boolean;
  maxAutoFixAttempts: number;
}

export function resolveEffectiveAutoTriggers(
  repoConfig: RepoConfig,
  localRepo: LocalRepoConfig,
): EffectiveAutoTriggers {
  return {
    autoReviewOnCiGreen: localRepo.autoReviewOnCiGreen ?? repoConfig.autoReviewOnCiGreen,
    autoFixOnCiFailure: localRepo.autoFixOnCiFailure ?? repoConfig.autoFixOnCiFailure,
    maxAutoFixAttempts: localRepo.maxAutoFixAttempts ?? repoConfig.maxAutoFixAttempts,
  };
}
