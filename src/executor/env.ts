const EXPLICIT_STRIPPED_KEYS = new Set([
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "GH_ENTERPRISE_TOKEN",
  "GITHUB_PAT",
  "GITHUB_APP_PRIVATE_KEY",
  "GIT_ASKPASS",
  "ADD_KIT_GIT_TOKEN",
]);

function shouldStripKey(key: string): boolean {
  if (EXPLICIT_STRIPPED_KEYS.has(key)) {
    return true;
  }
  if (/^(GH_|GITHUB_).*TOKEN/i.test(key)) {
    return true;
  }
  if (/PRIVATE_KEY/i.test(key)) {
    return true;
  }
  return false;
}

/**
 * Strips GitHub tokens, private keys, and interactive askpass helpers from subprocess environments.
 */
export function buildSanitizedEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
  extra: Record<string, string> = {},
): NodeJS.ProcessEnv {
  const sanitized: NodeJS.ProcessEnv = {};

  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined || shouldStripKey(key)) {
      continue;
    }
    sanitized[key] = value;
  }

  for (const [key, value] of Object.entries(extra)) {
    if (shouldStripKey(key)) {
      continue;
    }
    sanitized[key] = value;
  }

  sanitized.GIT_TERMINAL_PROMPT = "0";
  sanitized.GCM_INTERACTIVE = "never";

  return sanitized;
}
