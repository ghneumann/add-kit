import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Semaphore, StateStore, TargetMutex } from "./index.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "add-kit-state-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe("StateStore", () => {
  it("initializes empty state on ENOENT and persists atomically without leftover temp files", async () => {
    const dir = await makeTempDir();
    const statePath = join(dir, "nested", "state.json");
    const store = new StateStore(statePath);

    await store.load();
    const seeded = store.ensureRepoWatermark("octo/demo", new Date("2026-01-01T00:00:00.000Z"));
    expect(seeded).toBe("2026-01-01T00:00:00.000Z");

    // First-boot watermark is preserved on subsequent calls
    expect(store.ensureRepoWatermark("octo/demo", new Date("2026-02-01T00:00:00.000Z"))).toBe(
      "2026-01-01T00:00:00.000Z",
    );
    // Backward watermark update is ignored; forward advances
    expect(store.advanceRepoWatermark("octo/demo", "2025-12-31T00:00:00.000Z")).toBe(
      "2026-01-01T00:00:00.000Z",
    );
    expect(store.advanceRepoWatermark("octo/demo", "2026-01-02T00:00:00.000Z")).toBe(
      "2026-01-02T00:00:00.000Z",
    );

    store.markCommentProcessed("octo/demo", 10, 2);
    store.markCommentProcessed("octo/demo", 20, 2);
    store.markCommentProcessed("octo/demo", 30, 2);
    expect(store.hasProcessedComment("octo/demo", 10)).toBe(false);
    expect(store.hasProcessedComment("octo/demo", 20)).toBe(true);
    expect(store.hasProcessedComment("octo/demo", 30)).toBe(true);

    store.setPlannerConversationId("octo/demo", 42, "conv-plan-1");
    store.updatePullRequestState("octo/demo", 7, {
      issueNumber: 42,
      branchName: "add/issue-42",
      implementerConversationId: "conv-impl-1",
      lastBotPushedSha: "abc123",
      autoFix: { sha: "abc123", attempts: 1 },
    });
    store.setBotUserId("demo-planner", 999);
    store.setInstallationId("demo-planner", "octo/demo", 555);

    await store.save();

    const files = await readdir(join(dir, "nested"));
    expect(files).toEqual(["state.json"]);

    const reloaded = new StateStore(statePath);
    await reloaded.load();
    expect(reloaded.ensureRepoWatermark("octo/demo")).toBe("2026-01-02T00:00:00.000Z");
    expect(reloaded.hasProcessedComment("octo/demo", 30)).toBe(true);
    expect(reloaded.getPlannerConversationId("octo/demo", 42)).toBe("conv-plan-1");
    expect(reloaded.findPullRequestByIssue("octo/demo", 42)?.prNumber).toBe(7);
    expect(reloaded.findPullRequestByBranch("octo/demo", "add/issue-42")?.prNumber).toBe(7);
    expect(reloaded.getBotUserId("demo-planner")).toBe(999);
    expect(reloaded.getInstallationId("demo-planner", "octo/demo")).toBe(555);

    reloaded.deletePullRequestState("octo/demo", 7);
    expect(reloaded.getPullRequestState("octo/demo", 7)).toBeUndefined();
  });

  it("throws on corrupt JSON state files", async () => {
    const dir = await makeTempDir();
    const statePath = join(dir, "state.json");
    await writeFile(statePath, "{not valid json", "utf8");

    const store = new StateStore(statePath);
    await expect(store.load()).rejects.toThrow();
  });
});

describe("Semaphore", () => {
  it("enforces maxConcurrency, handles double release safely, and aborts waiters", async () => {
    const sem = new Semaphore(2);
    let current = 0;
    let maxSeen = 0;

    const release1 = await sem.acquire();
    const release2 = await sem.acquire();
    expect(sem.activeCount).toBe(2);

    // Double release must not decrement active count twice
    const abortedController = new AbortController();
    const abortedWaiter = sem.acquire(abortedController.signal);
    expect(sem.pendingCount).toBe(1);
    abortedController.abort(new Error("cancelled"));
    await expect(abortedWaiter).rejects.toThrow("cancelled");
    expect(sem.pendingCount).toBe(0);

    release1();
    release1();
    expect(sem.activeCount).toBe(1);
    release2();
    expect(sem.activeCount).toBe(0);

    await Promise.all(
      [1, 2, 3, 4, 5].map(() =>
        sem.run(async () => {
          current += 1;
          maxSeen = Math.max(maxSeen, current);
          await new Promise((r) => setTimeout(r, 10));
          current -= 1;
        }),
      ),
    );
    expect(maxSeen).toBe(2);
    expect(sem.activeCount).toBe(0);
  });
});

describe("TargetMutex", () => {
  it("serializes same target FIFO, supports tryAcquire, and allows independent targets", async () => {
    const mutex = new TargetMutex();
    const order: string[] = [];

    const first = mutex.tryAcquire("octo/demo#1");
    expect(first).not.toBeNull();
    expect(mutex.isLocked("octo/demo#1")).toBe(true);
    expect(mutex.tryAcquire("octo/demo#1")).toBeNull();

    // Independent target succeeds immediately
    const other = mutex.tryAcquire("octo/demo#2");
    expect(other).not.toBeNull();
    other?.();
    expect(mutex.isLocked("octo/demo#2")).toBe(false);

    const p1 = mutex.runExclusive("octo/demo#1", async () => {
      order.push("first-waiter");
    });
    const p2 = mutex.runExclusive("octo/demo#1", async () => {
      order.push("second-waiter");
    });

    first?.();
    await Promise.all([p1, p2]);

    expect(order).toEqual(["first-waiter", "second-waiter"]);
    expect(mutex.isLocked("octo/demo#1")).toBe(false);
  });
});
