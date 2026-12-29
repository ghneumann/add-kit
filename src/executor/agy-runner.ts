import { parseDurationMs } from "../config/index.js";
import { buildSanitizedEnv } from "./env.js";
import { runProcess } from "./process.js";
import { type AgyJsonOutput, AgyJsonOutputSchema } from "./schemas.js";
import type { AgentRunResult, ExecutorJob, PreparedWorkspace } from "./types.js";

const SAFETY_TIMEOUT_BUFFER_MS = 30_000;
const MAX_PROMPT_BYTES = 110_000;
const TRUNCATION_NOTICE = "\n\n[...prompt truncated to fit CLI argument limit...]";
const HEADLESS_COMMAND_SETTINGS = JSON.stringify({ permissions: { allow: ["command(*)"] } });

export interface RunAgyOptions {
  agyBinary: string;
  baseEnv?: NodeJS.ProcessEnv;
  killGraceMs?: number;
  safetyTimeoutBufferMs?: number;
}

export function boundPromptBytes(prompt: string, maxBytes: number = MAX_PROMPT_BYTES): string {
  const buf = Buffer.from(prompt, "utf8");
  if (buf.byteLength <= maxBytes) {
    return prompt;
  }

  const noticeBuf = Buffer.from(TRUNCATION_NOTICE, "utf8");
  let end = Math.max(0, maxBytes - noticeBuf.byteLength);
  // Avoid splitting a multi-byte UTF-8 sequence at the cut boundary.
  while (end > 0 && ((buf[end] ?? 0) & 0xc0) === 0x80) {
    end -= 1;
  }
  return `${buf.subarray(0, end).toString("utf8")}${TRUNCATION_NOTICE}`;
}

export function buildAgyArgs(
  job: ExecutorJob,
  includeResume: boolean,
  promptOverride?: string,
): string[] {
  const args: string[] = [
    "--output-format",
    "json",
    "--model",
    job.model,
    "--print-timeout",
    job.timeout,
  ];

  if (job.role === "implementer") {
    // Allow sandboxed commands in headless auto mode so commands flagged by the auto
    // classifier (e.g., chmod, shell scripts) are not denied; --sandbox enforces OS isolation.
    args.push("--mode", "auto", "--sandbox", "--settings", HEADLESS_COMMAND_SETTINGS);
  } else {
    // Allow sandboxed commands in headless plan mode so read-only inspection commands
    // (git status/diff/log, grep, etc.) are not auto-denied while file edits stay blocked.
    args.push("--mode", "plan", "--sandbox", "--settings", HEADLESS_COMMAND_SETTINGS);
  }

  if (job.jsonSchemaPath) {
    args.push("--json-schema", job.jsonSchemaPath);
  }

  if (includeResume && job.resumeConversationId) {
    args.push("--conversation", job.resumeConversationId);
  }

  if (job.antigravityProject) {
    args.push("--project", job.antigravityProject);
  }

  if (job.effort) {
    args.push("--effort", job.effort);
  }

  // Pass prompt via `--print=<value>` (not bare `-p` + stdin) so `agy` 1.6.x
  // parses multiline prompts and leading dashes cleanly without consuming the next flag.
  args.push(`--print=${boundPromptBytes(promptOverride ?? job.prompt)}`);

  return args;
}

export function buildEffectivePrompt(job: ExecutorJob, workspace: PreparedWorkspace): string {
  if (!job.antigravityProject) {
    return job.prompt;
  }

  const isolationDirective = `IMPORTANT WORKSPACE ISOLATION: Your active isolated git worktree is \`${workspace.path}\`. Even if \`${job.localRepoPath}\` also appears in Active Workspaces via \`--project\`, NEVER read, edit, or run commands against \`${job.localRepoPath}\`. Perform all file reads, edits, git operations, and verification commands strictly inside \`${workspace.path}\`.`;

  return `${isolationDirective}\n\n${job.prompt}`;
}

function parseAgyOutput(stdout: string): AgyJsonOutput {
  const trimmed = stdout.trim();
  if (!trimmed) {
    throw new Error("agy exited without JSON output on stdout");
  }

  try {
    return AgyJsonOutputSchema.parse(JSON.parse(trimmed));
  } catch {
    // Fallback: parse the last JSON object line in case non-JSON diagnostics preceded it.
    const lines = trimmed
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const line = lines[i];
      if (!line?.startsWith("{")) {
        continue;
      }
      try {
        return AgyJsonOutputSchema.parse(JSON.parse(line));
      } catch {
        // Keep searching upward.
      }
    }
    throw new Error(`Unable to parse agy JSON output: ${trimmed.slice(0, 400)}`);
  }
}

function createAbortError(message = "agy execution cancelled"): Error {
  const error = new Error(message);
  error.name = "AbortError";
  return error;
}

export async function runAgy(
  job: ExecutorJob,
  workspace: PreparedWorkspace,
  signal: AbortSignal | undefined,
  options: RunAgyOptions,
): Promise<AgentRunResult> {
  const extraEnv: Record<string, string> = {};
  if (job.role === "implementer" && job.gitIdentity) {
    extraEnv.GIT_AUTHOR_NAME = job.gitIdentity.name;
    extraEnv.GIT_AUTHOR_EMAIL = job.gitIdentity.email;
    extraEnv.GIT_COMMITTER_NAME = job.gitIdentity.name;
    extraEnv.GIT_COMMITTER_EMAIL = job.gitIdentity.email;
  }

  const env = buildSanitizedEnv(options.baseEnv, extraEnv);
  const timeoutMs =
    parseDurationMs(job.timeout) + (options.safetyTimeoutBufferMs ?? SAFETY_TIMEOUT_BUFFER_MS);

  const effectivePrompt = buildEffectivePrompt(job, workspace);

  const runOnce = async (includeResume: boolean) => {
    const args = buildAgyArgs(job, includeResume, effectivePrompt);
    return runProcess(options.agyBinary, args, {
      cwd: workspace.path,
      env,
      signal,
      timeoutMs,
      killGraceMs: options.killGraceMs,
    });
  };

  let resumedFallback = false;
  let result = await runOnce(Boolean(job.resumeConversationId));

  if (result.aborted) {
    throw createAbortError();
  }
  if (result.timedOut) {
    throw new Error(`agy timed out after ${job.timeout} (role=${job.role}, job=${job.id})`);
  }

  if (result.exitCode !== 0 && job.resumeConversationId) {
    resumedFallback = true;
    result = await runOnce(false);
    if (result.aborted) {
      throw createAbortError();
    }
    if (result.timedOut) {
      throw new Error(`agy timed out after ${job.timeout} (role=${job.role}, job=${job.id})`);
    }
  }

  if (result.exitCode !== 0) {
    const detail = result.stderr.trim() || result.stdout.trim() || `exit code ${result.exitCode}`;
    throw new Error(`agy failed (${result.exitCode}): ${detail.slice(0, 600)}`);
  }

  const parsed = parseAgyOutput(result.stdout);
  if (parsed.status.toUpperCase() !== "SUCCESS") {
    throw new Error(
      `agy reported non-success status "${parsed.status}": ${parsed.response.slice(0, 400)}`,
    );
  }

  if (parsed.response.trim().length === 0) {
    if (parsed.denied_actions && parsed.denied_actions.length > 0) {
      const deniedList = parsed.denied_actions
        .map((item) => (item.display_name ? `${item.display_name} (${item.action})` : item.action))
        .join(", ");
      throw new Error(`agy produced no output due to denied headless permissions: ${deniedList}`);
    }
    throw new Error(
      `agy returned an empty response (status="${parsed.status}", num_turns=${parsed.num_turns ?? 0})`,
    );
  }

  return {
    conversationId: parsed.conversation_id,
    status: parsed.status,
    response: parsed.response,
    durationSeconds: parsed.duration_seconds,
    numTurns: parsed.num_turns,
    resumedFallback,
  };
}
