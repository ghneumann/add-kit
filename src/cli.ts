#!/usr/bin/env node
import { readFileSync, realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DEFAULT_LOCAL_CONFIG_PATH, loadLocalConfig } from "./config/index.js";
import { createDispatcherGitHubClient, createGitOps, Dispatcher } from "./dispatcher/index.js";
import { formatDoctorReport, runDoctor } from "./doctor.js";
import { WorktreeExecutor } from "./executor/index.js";
import { GitHubAppManager } from "./github/index.js";
import { formatInitReport, runInit } from "./init.js";
import { StateStore } from "./state/index.js";

export function readPackageVersion(
  packageJsonPath = resolve(dirname(fileURLToPath(import.meta.url)), "..", "package.json"),
): string {
  const raw = readFileSync(packageJsonPath, "utf8");
  const parsed: unknown = JSON.parse(raw);
  const version =
    typeof parsed === "object" && parsed !== null && "version" in parsed
      ? (parsed as { version?: unknown }).version
      : undefined;
  if (typeof version !== "string" || version.trim().length === 0) {
    throw new Error(`Invalid or missing "version" field in ${packageJsonPath}`);
  }
  return version.trim();
}

export const VERSION = readPackageVersion();

export interface CliIo {
  stdout: (message: string) => void;
  stderr: (message: string) => void;
}

export interface CliDeps {
  startDispatcher: (configPath: string, io: CliIo) => Promise<void>;
}

const defaultIo: CliIo = {
  stdout: (message) => process.stdout.write(message),
  stderr: (message) => process.stderr.write(message),
};

async function defaultStartDispatcher(configPath: string, io: CliIo): Promise<void> {
  const config = await loadLocalConfig(configPath, { verifyKeyPermissions: true });
  const stateStore = new StateStore(config.statePath);
  const appManager = new GitHubAppManager({ apps: config.apps, cache: stateStore });
  const github = createDispatcherGitHubClient(appManager);
  const executor = new WorktreeExecutor({ agyBinary: config.agyBinary });
  const gitOps = createGitOps();

  const dispatcher = new Dispatcher({
    config,
    stateStore,
    github,
    executor,
    gitOps,
    logger: {
      info: (msg) => io.stdout(`[add-kit] ${msg}\n`),
      warn: (msg) => io.stderr(`[add-kit] WARN: ${msg}\n`),
      error: (msg) => io.stderr(`[add-kit] ERROR: ${msg}\n`),
    },
  });

  const onSignal = (signal: NodeJS.Signals) => {
    io.stdout(`[add-kit] Received ${signal}, shutting down gracefully...\n`);
    void dispatcher.stop();
  };

  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);

  io.stdout(
    `[add-kit] Starting dispatcher for ${config.repos.length} repo(s), polling every ${config.pollIntervalSeconds}s\n`,
  );

  try {
    await dispatcher.start();
  } finally {
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
  }
}

const defaultDeps: CliDeps = {
  startDispatcher: defaultStartDispatcher,
};

export function formatUsage(): string {
  return [
    "Usage: add-kit <command>",
    "",
    "Commands:",
    "  start                       Start the multi-repo polling dispatcher",
    "  doctor                      Verify GitHub App credentials, key permissions, and local setup",
    "  init <repo-path> [--force]  Scaffold starter templates into a repository",
    "",
    "Options:",
    "  --config PATH  Path to local dispatcher config (default: ~/.config/add-kit/config.yaml)",
    "  --force, -f    Overwrite existing files when running init",
    "  -h, --help     Show this help message",
    "  -v, --version  Show version number",
  ].join("\n");
}

function parseConfigFlag(args: readonly string[]): { configPath?: string; error?: string } {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--config") {
      const value = args[i + 1];
      if (!value) {
        return { error: "Missing value for --config" };
      }
      return { configPath: value };
    }
    if (arg?.startsWith("--config=")) {
      const value = arg.slice("--config=".length);
      if (!value) {
        return { error: "Missing value for --config" };
      }
      return { configPath: value };
    }
  }
  return {};
}

function parseInitArgs(args: readonly string[]): {
  repoPath?: string;
  force: boolean;
  error?: string;
} {
  let repoPath: string | undefined;
  let force = false;

  for (const arg of args) {
    if (arg === "--force" || arg === "-f") {
      force = true;
      continue;
    }
    if (arg.startsWith("-")) {
      return { force, error: `Unknown option for init: ${arg}` };
    }
    if (repoPath !== undefined) {
      return { force, error: `Unexpected argument for init: ${arg}` };
    }
    repoPath = arg;
  }

  if (!repoPath) {
    return { force, error: "Missing required <repo-path> argument for init" };
  }

  return { repoPath, force };
}

export async function runCli(
  argv: readonly string[],
  io: CliIo = defaultIo,
  deps: Partial<CliDeps> = {},
): Promise<number> {
  const command = argv[0];

  if (!command || command === "--help" || command === "-h") {
    io.stdout(`${formatUsage()}\n`);
    return 0;
  }

  if (command === "--version" || command === "-v") {
    io.stdout(`${VERSION}\n`);
    return 0;
  }

  if (command === "doctor") {
    const flag = parseConfigFlag(argv.slice(1));
    if (flag.error) {
      io.stderr(`${flag.error}\n\n${formatUsage()}\n`);
      return 1;
    }
    const report = await runDoctor({ configPath: flag.configPath });
    io.stdout(`${formatDoctorReport(report)}\n`);
    return report.ok ? 0 : 1;
  }

  if (command === "start") {
    const flag = parseConfigFlag(argv.slice(1));
    if (flag.error) {
      io.stderr(`${flag.error}\n\n${formatUsage()}\n`);
      return 1;
    }
    const configPath = flag.configPath ?? DEFAULT_LOCAL_CONFIG_PATH;
    const startDispatcher = deps.startDispatcher ?? defaultDeps.startDispatcher;
    try {
      await startDispatcher(configPath, io);
      return 0;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      io.stderr(`Failed to start dispatcher: ${message}\n`);
      return 1;
    }
  }

  if (command === "init") {
    const parsed = parseInitArgs(argv.slice(1));
    if (parsed.error || !parsed.repoPath) {
      io.stderr(`${parsed.error ?? "Invalid arguments for init"}\n\n${formatUsage()}\n`);
      return 1;
    }
    try {
      const result = await runInit({ repoPath: parsed.repoPath, force: parsed.force });
      io.stdout(`${formatInitReport(result)}\n`);
      return 0;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      io.stderr(`Failed to initialize repository: ${message}\n`);
      return 1;
    }
  }

  io.stderr(`Unknown command: ${command}\n\n${formatUsage()}\n`);
  return 1;
}

function isDirectExecution(): boolean {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  let resolvedEntry: string;
  try {
    resolvedEntry = realpathSync(entry);
  } catch {
    resolvedEntry = resolve(entry);
  }
  return pathToFileURL(resolvedEntry).href === import.meta.url;
}

if (isDirectExecution()) {
  runCli(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(`Fatal error: ${message}\n`);
      process.exitCode = 1;
    },
  );
}
