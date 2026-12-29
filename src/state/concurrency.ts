export type ReleaseFn = () => void;

interface Waiter {
  grant: (release: ReleaseFn) => void;
  reject: (reason: unknown) => void;
  cleanup?: () => void;
}

function createAbortError(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  if (reason instanceof Error) {
    return reason;
  }
  const error = new Error(typeof reason === "string" ? reason : "Operation aborted");
  error.name = "AbortError";
  return error;
}

export class Semaphore {
  private readonly maxConcurrency: number;
  private active = 0;
  private readonly waiters: Waiter[] = [];

  constructor(maxConcurrency: number) {
    if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1) {
      throw new Error(`Semaphore maxConcurrency must be an integer >= 1, got ${maxConcurrency}`);
    }
    this.maxConcurrency = maxConcurrency;
  }

  get activeCount(): number {
    return this.active;
  }

  get pendingCount(): number {
    return this.waiters.length;
  }

  private createRelease(): ReleaseFn {
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      this.active -= 1;

      const next = this.waiters.shift();
      if (next) {
        next.cleanup?.();
        this.active += 1;
        next.grant(this.createRelease());
      }
    };
  }

  acquire(signal?: AbortSignal): Promise<ReleaseFn> {
    if (signal?.aborted) {
      return Promise.reject(createAbortError(signal));
    }

    if (this.active < this.maxConcurrency) {
      this.active += 1;
      return Promise.resolve(this.createRelease());
    }

    return new Promise<ReleaseFn>((resolve, reject) => {
      const waiter: Waiter = {
        grant: resolve,
        reject,
      };

      if (signal) {
        const onAbort = () => {
          const index = this.waiters.indexOf(waiter);
          if (index !== -1) {
            this.waiters.splice(index, 1);
          }
          reject(createAbortError(signal));
        };
        signal.addEventListener("abort", onAbort, { once: true });
        waiter.cleanup = () => signal.removeEventListener("abort", onAbort);
      }

      this.waiters.push(waiter);
    });
  }

  async run<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const release = await this.acquire(signal);
    try {
      return await fn();
    } finally {
      release();
    }
  }
}

export class TargetMutex {
  private readonly lockedTargets = new Set<string>();
  private readonly waitersByTarget = new Map<string, Waiter[]>();

  isLocked(targetKey: string): boolean {
    return this.lockedTargets.has(targetKey);
  }

  tryAcquire(targetKey: string): ReleaseFn | null {
    if (this.lockedTargets.has(targetKey)) {
      return null;
    }
    this.lockedTargets.add(targetKey);
    return this.createRelease(targetKey);
  }

  private createRelease(targetKey: string): ReleaseFn {
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;

      const queue = this.waitersByTarget.get(targetKey);
      const next = queue?.shift();
      if (next) {
        next.cleanup?.();
        if (queue && queue.length === 0) {
          this.waitersByTarget.delete(targetKey);
        }
        next.grant(this.createRelease(targetKey));
        return;
      }

      this.waitersByTarget.delete(targetKey);
      this.lockedTargets.delete(targetKey);
    };
  }

  acquire(targetKey: string, signal?: AbortSignal): Promise<ReleaseFn> {
    if (signal?.aborted) {
      return Promise.reject(createAbortError(signal));
    }

    const immediate = this.tryAcquire(targetKey);
    if (immediate) {
      return Promise.resolve(immediate);
    }

    return new Promise<ReleaseFn>((resolve, reject) => {
      const waiter: Waiter = {
        grant: resolve,
        reject,
      };

      const queue = this.waitersByTarget.get(targetKey) ?? [];
      queue.push(waiter);
      this.waitersByTarget.set(targetKey, queue);

      if (signal) {
        const onAbort = () => {
          const currentQueue = this.waitersByTarget.get(targetKey);
          if (currentQueue) {
            const index = currentQueue.indexOf(waiter);
            if (index !== -1) {
              currentQueue.splice(index, 1);
            }
            if (currentQueue.length === 0) {
              this.waitersByTarget.delete(targetKey);
            }
          }
          reject(createAbortError(signal));
        };
        signal.addEventListener("abort", onAbort, { once: true });
        waiter.cleanup = () => signal.removeEventListener("abort", onAbort);
      }
    });
  }

  async runExclusive<T>(targetKey: string, fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const release = await this.acquire(targetKey, signal);
    try {
      return await fn();
    } finally {
      release();
    }
  }
}
