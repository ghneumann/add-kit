import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export const DEFAULT_LOCAL_CONFIG_PATH = "~/.config/add-kit/config.yaml";
export const DEFAULT_STATE_PATH = "~/.local/state/add-kit/state.json";
export const DEFAULT_AGY_BINARY = "~/.local/bin/agy";

export interface KeyPermissionCheck {
  ok: boolean;
  path: string;
  mode?: number;
  reason?: string;
}

export function expandTilde(inputPath: string, homeDir: string = homedir()): string {
  if (inputPath === "~") {
    return homeDir;
  }
  if (inputPath.startsWith("~/")) {
    return join(homeDir, inputPath.slice(2));
  }
  return inputPath;
}

export function resolveHomePath(inputPath: string, homeDir: string = homedir()): string {
  return resolve(expandTilde(inputPath, homeDir));
}

/**
 * Verifies private key existence and permissions via stat() ONLY.
 * Never reads or logs private key file contents.
 */
export async function checkPrivateKeyPermissions(keyPath: string): Promise<KeyPermissionCheck> {
  const resolvedPath = resolve(keyPath);
  try {
    const fileStat = await stat(resolvedPath);
    if (!fileStat.isFile()) {
      return {
        ok: false,
        path: resolvedPath,
        reason: "Private key path is not a regular file",
      };
    }

    const mode = fileStat.mode & 0o777;
    if ((mode & 0o077) !== 0) {
      return {
        ok: false,
        path: resolvedPath,
        mode,
        reason: `Private key permissions ${formatOctalMode(mode)} are too permissive (expected 0600 or stricter; group/other bits must be 0)`,
      };
    }

    return {
      ok: true,
      path: resolvedPath,
      mode,
    };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      return {
        ok: false,
        path: resolvedPath,
        reason: "Private key file does not exist",
      };
    }
    return {
      ok: false,
      path: resolvedPath,
      reason: `Unable to stat private key file${code ? ` (${code})` : ""}`,
    };
  }
}

export function formatOctalMode(mode: number): string {
  return `0${mode.toString(8).padStart(3, "0")}`;
}
