#!/usr/bin/env node
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { formatDoctorReport, runDoctor } from "./doctor.js";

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
    "  doctor         Verify GitHub App credentials, key permissions, and local setup",
    "  init           Scaffold starter templates into a repository (coming in Milestone 4)",
    "",
    "Options:",
    "  --config PATH  Path to local dispatcher config (default: ~/.config/add-kit/config.yaml)",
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

export async function runCli(argv: readonly string[], io: CliIo = defaultIo): Promise<number> {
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

  if (command === "start" || command === "init") {
    const milestone = command === "start" ? "Milestone 3" : "Milestone 4";
    io.stderr(`Command "${command}" is not implemented yet (coming in ${milestone}).\n`);
    return 1;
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
