import { readFile } from "node:fs/promises";
import { isAbsolute, relative, sep } from "node:path";
import { parse as parseYaml } from "yaml";
import { checkPrivateKeyPermissions, DEFAULT_LOCAL_CONFIG_PATH, resolveHomePath } from "./paths.js";
import {
  type DispatchedRole,
  type LocalConfig,
  LocalConfigSchema,
  type RepoConfig,
  RepoConfigSchema,
} from "./schemas.js";

const DISPATCHED_ROLES: readonly DispatchedRole[] = ["planner", "implementer", "reviewer"];

export interface LoadLocalConfigOptions {
  homeDir?: string;
  verifyKeyPermissions?: boolean;
}

function isStrictlyOutside(parentDir: string, candidateDir: string): boolean {
  const rel = relative(parentDir, candidateDir);
  if (rel === "") {
    return false;
  }
  return isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`);
}

export async function loadLocalConfig(
  configPath: string = DEFAULT_LOCAL_CONFIG_PATH,
  options: LoadLocalConfigOptions = {},
): Promise<LocalConfig> {
  const homeDir = options.homeDir;
  const resolvedConfigPath = resolveHomePath(configPath, homeDir);
  const rawYaml = await readFile(resolvedConfigPath, "utf8");
  const parsedYaml = parseYaml(rawYaml);
  const parsed = LocalConfigSchema.parse(parsedYaml);

  const normalized: LocalConfig = {
    ...parsed,
    statePath: resolveHomePath(parsed.statePath, homeDir),
    agyBinary: resolveHomePath(parsed.agyBinary, homeDir),
    apps: {
      planner: {
        ...parsed.apps.planner,
        privateKeyPath: resolveHomePath(parsed.apps.planner.privateKeyPath, homeDir),
      },
      implementer: {
        ...parsed.apps.implementer,
        privateKeyPath: resolveHomePath(parsed.apps.implementer.privateKeyPath, homeDir),
      },
      reviewer: {
        ...parsed.apps.reviewer,
        privateKeyPath: resolveHomePath(parsed.apps.reviewer.privateKeyPath, homeDir),
      },
    },
    repos: parsed.repos.map((repo) => ({
      ...repo,
      localPath: resolveHomePath(repo.localPath, homeDir),
      worktreesDir: resolveHomePath(repo.worktreesDir, homeDir),
    })),
  };

  for (const repo of normalized.repos) {
    if (!isStrictlyOutside(repo.localPath, repo.worktreesDir)) {
      throw new Error(
        `Invalid worktreesDir for "${repo.slug}": worktreesDir (${repo.worktreesDir}) must be strictly outside localPath (${repo.localPath})`,
      );
    }
  }

  if (options.verifyKeyPermissions) {
    for (const role of DISPATCHED_ROLES) {
      const check = await checkPrivateKeyPermissions(normalized.apps[role].privateKeyPath);
      if (!check.ok) {
        throw new Error(`Invalid private key for role "${role}": ${check.reason} (${check.path})`);
      }
    }
  }

  return normalized;
}

export function parseRepoConfig(yamlContent: string): RepoConfig {
  const trimmed = yamlContent.trim();
  if (trimmed === "") {
    return RepoConfigSchema.parse({});
  }
  const parsedYaml = parseYaml(trimmed);
  return RepoConfigSchema.parse(parsedYaml ?? {});
}

export async function loadRepoConfigFile(filePath: string): Promise<RepoConfig> {
  try {
    const content = await readFile(filePath, "utf8");
    return parseRepoConfig(content);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return RepoConfigSchema.parse({});
    }
    throw error;
  }
}
