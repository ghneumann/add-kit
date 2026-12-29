#!/usr/bin/env node
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const VERSION = "0.1.0";

export interface CliIo {
  stdout: (message: string) => void;
  stderr: (message: string) => void;
}

const defaultIo: CliIo = {
  stdout: (message) => process.stdout.write(message),
  stderr: (message) => process.stderr.write(message),
};

export function formatUsage(): string {
  return [
    "Usage: add-kit <command>",
    "",
    "Commands:",
    "  start          Start the multi-repo polling dispatcher (coming in Milestone 3)",
    "  doctor         Verify GitHub App credentials and local setup (coming in Milestone 2)",
    "  init           Scaffold starter templates into a repository (coming in Milestone 4)",
    "",
    "Options:",
    "  -h, --help     Show this help message",
    "  -v, --version  Show version number",
  ].join("\n");
}

export function runCli(argv: readonly string[], io: CliIo = defaultIo): number {
  const command = argv[0];

  if (!command || command === "--help" || command === "-h") {
    io.stdout(`${formatUsage()}\n`);
    return 0;
  }

  if (command === "--version" || command === "-v") {
    io.stdout(`${VERSION}\n`);
    return 0;
  }

  io.stderr(`Unknown command: ${command}\n\n${formatUsage()}\n`);
  return 1;
}

function isDirectExecution(): boolean {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  return pathToFileURL(resolve(entry)).href === import.meta.url;
}

if (isDirectExecution()) {
  process.exitCode = runCli(process.argv.slice(2));
}
