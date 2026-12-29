import { spawn } from "node:child_process";

export interface RunProcessOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  stdin?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  killGraceMs?: number;
}

export interface RunProcessResult {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  aborted: boolean;
  timedOut: boolean;
}

const DEFAULT_KILL_GRACE_MS = 5_000;

function createAbortError(message = "Process aborted"): Error {
  const error = new Error(message);
  error.name = "AbortError";
  return error;
}

function signalProcessTree(
  child: ReturnType<typeof spawn>,
  sig: NodeJS.Signals,
  useProcessGroup: boolean,
): void {
  const pid = child.pid;
  if (useProcessGroup && pid !== undefined) {
    try {
      process.kill(-pid, sig);
      return;
    } catch {
      // Fall back to signaling the direct child if group kill fails.
    }
  }
  try {
    child.kill(sig);
  } catch {
    // Process already exited.
  }
}

export function runProcess(
  command: string,
  args: readonly string[],
  options: RunProcessOptions = {},
): Promise<RunProcessResult> {
  if (options.signal?.aborted) {
    return Promise.reject(createAbortError());
  }

  const useProcessGroup = process.platform !== "win32";
  const killGraceMs = options.killGraceMs ?? DEFAULT_KILL_GRACE_MS;

  return new Promise<RunProcessResult>((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["pipe", "pipe", "pipe"],
      detached: useProcessGroup,
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let settled = false;
    let aborted = false;
    let timedOut = false;
    let terminationStarted = false;
    let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
    let killTimer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = () => {
      if (timeoutTimer !== undefined) {
        clearTimeout(timeoutTimer);
        timeoutTimer = undefined;
      }
      if (killTimer !== undefined) {
        clearTimeout(killTimer);
        killTimer = undefined;
      }
      if (options.signal) {
        options.signal.removeEventListener("abort", onAbort);
      }
    };

    const startTermination = () => {
      if (terminationStarted || settled) {
        return;
      }
      terminationStarted = true;
      signalProcessTree(child, "SIGTERM", useProcessGroup);
      killTimer = setTimeout(() => {
        if (!settled) {
          signalProcessTree(child, "SIGKILL", useProcessGroup);
        }
      }, killGraceMs);
      killTimer.unref?.();
    };

    const onAbort = () => {
      aborted = true;
      startTermination();
    };

    child.stdout?.on("data", (chunk: Buffer) => {
      stdoutChunks.push(chunk);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderrChunks.push(chunk);
    });

    if (options.signal) {
      options.signal.addEventListener("abort", onAbort, { once: true });
    }

    if (options.timeoutMs !== undefined && options.timeoutMs > 0) {
      timeoutTimer = setTimeout(() => {
        timedOut = true;
        startTermination();
      }, options.timeoutMs);
      timeoutTimer.unref?.();
    }

    child.on("error", (error) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      if (aborted) {
        reject(createAbortError());
        return;
      }
      reject(error);
    });

    child.on("close", (exitCode, sig) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      resolve({
        exitCode,
        signal: sig,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
        aborted,
        timedOut,
      });
    });

    child.stdin?.on("error", () => {
      // Ignore EPIPE when child exits before reading stdin.
    });

    if (options.stdin !== undefined) {
      child.stdin?.end(options.stdin, "utf8");
    } else {
      child.stdin?.end();
    }
  });
}
