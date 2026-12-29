import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const ROOT_DIR = resolve(import.meta.dirname, "..");
const INSTALL_SCRIPT = resolve(ROOT_DIR, "scripts", "install.sh");
const SYSTEMD_TEMPLATES_DIR = resolve(ROOT_DIR, "templates", "systemd");

interface TestSandbox {
  root: string;
  home: string;
  bin: string;
  fixtures: string;
  ghLog: string;
  systemctlLog: string;
  latestTagFile: string;
  systemctlStateFile: string;
  pgrepExitFile: string;
  startTimestampFile: string;
  cleanup: () => Promise<void>;
}

const sandboxes: TestSandbox[] = [];

afterEach(async () => {
  while (sandboxes.length > 0) {
    const sb = sandboxes.pop();
    if (sb) {
      await sb.cleanup();
    }
  }
});

async function writeExecutable(filePath: string, content: string): Promise<void> {
  await writeFile(filePath, content, "utf8");
  await chmod(filePath, 0o755);
}

async function createSandbox(): Promise<TestSandbox> {
  const root = await mkdtemp(join(tmpdir(), "add-kit-install-test-"));
  const home = join(root, "home");
  const bin = join(root, "bin");
  const fixtures = join(root, "fixtures");
  const ghLog = join(root, "gh.log");
  const systemctlLog = join(root, "systemctl.log");
  const latestTagFile = join(root, "latest-tag");
  const systemctlStateFile = join(root, "systemctl-state");
  const pgrepExitFile = join(root, "pgrep-exit");
  const startTimestampFile = join(root, "start-timestamp");

  await mkdir(home, { recursive: true });
  await mkdir(bin, { recursive: true });
  await mkdir(fixtures, { recursive: true });
  await writeFile(ghLog, "", "utf8");
  await writeFile(systemctlLog, "", "utf8");
  await writeFile(latestTagFile, "v0.1.0\n", "utf8");

  const mockGh = `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$*" >> "${ghLog}"
if [ "$1" = "auth" ] && [ "\${2:-}" = "status" ]; then
  exit 0
fi
if [ "$1" = "release" ] && [ "\${2:-}" = "view" ]; then
  cat "${latestTagFile}"
  exit 0
fi
if [ "$1" = "release" ] && [ "\${2:-}" = "download" ]; then
  shift 2
  tag="$1"
  shift
  dest=""
  patterns=()
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --dir)
        dest="$2"
        shift 2
        ;;
      --pattern)
        patterns+=("$2")
        shift 2
        ;;
      --repo)
        shift 2
        ;;
      *)
        shift
        ;;
    esac
  done
  for p in "\${patterns[@]}"; do
    src="${fixtures}/$tag/$p"
    if [ ! -f "$src" ]; then
      echo "mock gh: missing fixture $src" >&2
      exit 1
    fi
    cp "$src" "$dest/$p"
  done
  exit 0
fi
echo "mock gh: unexpected args: $*" >&2
exit 1
`;
  await writeExecutable(join(bin, "gh"), mockGh);

  const sb: TestSandbox = {
    root,
    home,
    bin,
    fixtures,
    ghLog,
    systemctlLog,
    latestTagFile,
    systemctlStateFile,
    pgrepExitFile,
    startTimestampFile,
    cleanup: async () => {
      await rm(root, { recursive: true, force: true });
    },
  };
  sandboxes.push(sb);
  return sb;
}

async function createReleaseFixture(
  sb: TestSandbox,
  tag: string,
  options: { corruptChecksum?: boolean } = {},
): Promise<void> {
  const version = tag.startsWith("v") ? tag.slice(1) : tag;
  const stage = join(sb.root, `stage-${tag}`);
  const outDir = join(sb.fixtures, tag);

  await mkdir(join(stage, "dist"), { recursive: true });
  await mkdir(join(stage, "plugin"), { recursive: true });
  await mkdir(join(stage, "scripts"), { recursive: true });
  await mkdir(join(stage, "templates", "systemd"), { recursive: true });
  await mkdir(outDir, { recursive: true });

  await writeExecutable(
    join(stage, "dist", "cli.js"),
    `#!/usr/bin/env node
if (process.argv.includes("--version")) {
  process.stdout.write(${JSON.stringify(`${version}\n`)});
}
`,
  );
  await writeFile(
    join(stage, "plugin", "plugin.json"),
    JSON.stringify({ name: "add-kit", version }, null, 2),
    "utf8",
  );
  await copyFile(INSTALL_SCRIPT, join(stage, "scripts", "install.sh"));
  await chmod(join(stage, "scripts", "install.sh"), 0o755);

  for (const unit of ["add-kit.service", "add-kit-update.service", "add-kit-update.timer"]) {
    await copyFile(join(SYSTEMD_TEMPLATES_DIR, unit), join(stage, "templates", "systemd", unit));
  }

  const tarballName = `add-kit-${tag}.tar.gz`;
  const tarballPath = join(outDir, tarballName);
  execFileSync("tar", ["-czf", tarballPath, "-C", stage, "."]);

  const bytes = await readFile(tarballPath);
  const realHash = createHash("sha256").update(bytes).digest("hex");
  const writtenHash = options.corruptChecksum
    ? realHash.replace(/^./, realHash.startsWith("0") ? "1" : "0")
    : realHash;

  await writeFile(join(outDir, "SHA256SUMS"), `${writtenHash}  ${tarballName}\n`, "utf8");
  await rm(stage, { recursive: true, force: true });
}

function makeEnv(sb: TestSandbox, pathPrefix?: string): NodeJS.ProcessEnv {
  const pathParts = [
    pathPrefix,
    sb.bin,
    ...(pathPrefix ? [] : [dirname(process.execPath)]),
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
  ].filter((part): part is string => Boolean(part));
  return {
    HOME: sb.home,
    PATH: pathParts.join(":"),
    TERM: "dumb",
  };
}

function runInstaller(
  sb: TestSandbox,
  args: string[],
  options: { scriptPath?: string; pathPrefix?: string } = {},
) {
  return spawnSync("bash", [options.scriptPath ?? INSTALL_SCRIPT, ...args], {
    env: makeEnv(sb, options.pathPrefix),
    encoding: "utf8",
  });
}

async function readGhDownloads(sb: TestSandbox): Promise<string[]> {
  const content = await readFile(sb.ghLog, "utf8");
  return content
    .split("\n")
    .filter((line) => line.startsWith("release download "))
    .map((line) => line.trim());
}

describe("scripts/install.sh", () => {
  it("performs a fresh install, links XDG paths, pins Node, and skips re-download unless --force", async () => {
    const sb = await createSandbox();
    await createReleaseFixture(sb, "v0.1.0");

    const first = runInstaller(sb, ["--no-timer"]);
    expect(first.status, first.stderr).toBe(0);

    const installRoot = join(sb.home, ".local", "share", "add-kit");
    const currentLink = join(installRoot, "current");
    const addKitBin = join(sb.home, ".local", "bin", "add-kit");
    const updateBin = join(sb.home, ".local", "bin", "add-kit-update");
    const pluginLink = join(sb.home, ".gemini", "config", "plugins", "add-kit");

    expect(await readlink(currentLink)).toBe("releases/v0.1.0");
    expect(await readlink(updateBin)).toBe(`${currentLink}/scripts/install.sh`);
    expect(await readlink(pluginLink)).toBe(`${currentLink}/plugin`);
    expect((await lstat(addKitBin)).mode & 0o111).not.toBe(0);

    // Wrapper works even with a minimal non-interactive PATH (no nvm).
    const cliVersion = spawnSync(addKitBin, ["--version"], {
      env: { HOME: sb.home, PATH: "/usr/bin:/bin" },
      encoding: "utf8",
    });
    expect(cliVersion.status, cliVersion.stderr).toBe(0);
    expect(cliVersion.stdout.trim()).toBe("0.1.0");

    // Timer unit files must not be installed with --no-timer.
    const systemdDir = join(sb.home, ".config", "systemd", "user");
    await expect(readdir(systemdDir)).rejects.toThrow();

    expect((await readGhDownloads(sb)).length).toBe(1);

    // Re-running without --force is idempotent and skips re-downloading.
    const second = runInstaller(sb, ["--no-timer"]);
    expect(second.status, second.stderr).toBe(0);
    expect((await readGhDownloads(sb)).length).toBe(1);

    // Re-running with --force re-downloads the release.
    const forced = runInstaller(sb, ["--no-timer", "--force"]);
    expect(forced.status, forced.stderr).toBe(0);
    expect((await readGhDownloads(sb)).length).toBe(2);
  });

  it("fails closed on checksum mismatch without modifying current", async () => {
    const sb = await createSandbox();
    await createReleaseFixture(sb, "v0.1.0");
    await createReleaseFixture(sb, "v0.2.0", { corruptChecksum: true });

    const installV1 = runInstaller(sb, ["--no-timer", "v0.1.0"]);
    expect(installV1.status, installV1.stderr).toBe(0);

    const installV2 = runInstaller(sb, ["--no-timer", "v0.2.0"]);
    expect(installV2.status).not.toBe(0);
    expect(installV2.stderr.toLowerCase()).toContain("checksum");

    const installRoot = join(sb.home, ".local", "share", "add-kit");
    expect(await readlink(join(installRoot, "current"))).toBe("releases/v0.1.0");
    const releases = await readdir(join(installRoot, "releases"));
    expect(releases).toEqual(["v0.1.0"]);
  });

  it("supports upgrades, rollbacks, and --keep retention pruning without pruning active release", async () => {
    const sb = await createSandbox();
    for (const tag of ["v0.1.0", "v0.2.0", "v0.3.0", "v0.4.0"]) {
      await createReleaseFixture(sb, tag);
    }

    for (const tag of ["v0.1.0", "v0.2.0", "v0.3.0", "v0.4.0"]) {
      const res = runInstaller(sb, ["--no-timer", "--keep", "2", tag]);
      expect(res.status, res.stderr).toBe(0);
    }

    const installRoot = join(sb.home, ".local", "share", "add-kit");
    const releasesDir = join(installRoot, "releases");
    const currentLink = join(installRoot, "current");
    const addKitBin = join(sb.home, ".local", "bin", "add-kit");
    const updateBin = join(sb.home, ".local", "bin", "add-kit-update");

    expect(await readlink(currentLink)).toBe("releases/v0.4.0");
    expect((await readdir(releasesDir)).sort()).toEqual(["v0.3.0", "v0.4.0"]);

    const v4 = spawnSync(addKitBin, ["--version"], {
      env: { HOME: sb.home, PATH: "/usr/bin:/bin" },
      encoding: "utf8",
    });
    expect(v4.stdout.trim()).toBe("0.4.0");

    const downloadsBeforeRollback = (await readGhDownloads(sb)).length;

    // Roll back to retained v0.3.0 via add-kit-update without re-downloading.
    const rollbackV3 = spawnSync(updateBin, ["v0.3.0", "--no-timer", "--keep", "2"], {
      env: makeEnv(sb),
      encoding: "utf8",
    });
    expect(rollbackV3.status, rollbackV3.stderr).toBe(0);
    expect(await readlink(currentLink)).toBe("releases/v0.3.0");
    expect((await readGhDownloads(sb)).length).toBe(downloadsBeforeRollback);

    // Roll back to pruned v0.1.0 with --keep 2; active v0.1.0 must never be pruned.
    const rollbackV1 = spawnSync(updateBin, ["v0.1.0", "--no-timer", "--keep", "2"], {
      env: makeEnv(sb),
      encoding: "utf8",
    });
    expect(rollbackV1.status, rollbackV1.stderr).toBe(0);
    expect(await readlink(currentLink)).toBe("releases/v0.1.0");
    expect((await readdir(releasesDir)).sort()).toEqual(["v0.1.0", "v0.4.0"]);
  });

  it("supports --dry-run without modifying HOME", async () => {
    const sb = await createSandbox();
    await createReleaseFixture(sb, "v0.1.0");

    const res = runInstaller(sb, ["--dry-run"]);
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toContain("Dry run");
    expect(res.stdout).toContain("v0.1.0");
    expect(await readdir(sb.home)).toEqual([]);
  });

  it("falls back from older Node on PATH to highest ~/.nvm/versions/node/v22*/bin/node", async () => {
    const sb = await createSandbox();
    await createReleaseFixture(sb, "v0.1.0");

    const oldNodeDir = join(sb.root, "old-node");
    await mkdir(oldNodeDir, { recursive: true });
    await writeExecutable(
      join(oldNodeDir, "node"),
      `#!/usr/bin/env bash
if [ "\${1:-}" = "--version" ]; then
  echo "v20.11.0"
  exit 0
fi
exit 1
`,
    );

    const nvmV22Low = join(sb.home, ".nvm", "versions", "node", "v22.9.0", "bin");
    const nvmV22High = join(sb.home, ".nvm", "versions", "node", "v22.18.0", "bin");
    await mkdir(nvmV22Low, { recursive: true });
    await mkdir(nvmV22High, { recursive: true });

    await writeExecutable(
      join(nvmV22Low, "node"),
      `#!/usr/bin/env bash
if [ "\${1:-}" = "--version" ]; then
  echo "v22.9.0"
  exit 0
fi
exec ${JSON.stringify(process.execPath)} "$@"
`,
    );
    await writeExecutable(
      join(nvmV22High, "node"),
      `#!/usr/bin/env bash
if [ "\${1:-}" = "--version" ]; then
  echo "v22.18.0"
  exit 0
fi
exec ${JSON.stringify(process.execPath)} "$@"
`,
    );

    const res = runInstaller(sb, ["--no-timer"], { pathPrefix: oldNodeDir });
    expect(res.status, res.stderr).toBe(0);

    const wrapper = await readFile(join(sb.home, ".local", "bin", "add-kit"), "utf8");
    expect(wrapper).toContain(join(nvmV22High, "node"));
  });

  it("installs systemd --user timer, skips gracefully when unavailable, and defers busy restarts", async () => {
    const sb = await createSandbox();
    await createReleaseFixture(sb, "v0.1.0");
    await createReleaseFixture(sb, "v0.2.0");

    await writeFile(sb.systemctlStateFile, "available", "utf8");
    await writeFile(sb.pgrepExitFile, "1", "utf8");
    await writeFile(sb.startTimestampFile, "2026-01-01 00:00:00 UTC", "utf8");

    const mockSystemctl = `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$*" >> "${sb.systemctlLog}"
state="$(cat "${sb.systemctlStateFile}")"
if [ "\${1:-}" = "--user" ] && [ "\${2:-}" = "show-environment" ]; then
  [ "$state" != "unavailable" ]
  exit $?
fi
if [ "\${1:-}" = "--user" ] && [ "\${2:-}" = "daemon-reload" ]; then
  exit 0
fi
if [ "\${1:-}" = "--user" ] && [ "\${2:-}" = "enable" ]; then
  exit 0
fi
if [ "\${1:-}" = "--user" ] && [ "\${2:-}" = "is-active" ]; then
  [ "$state" = "active" ]
  exit $?
fi
if [ "\${1:-}" = "--user" ] && [ "\${2:-}" = "show" ]; then
  if [[ "$*" == *"MainPID"* ]]; then
    echo "${String(process.pid)}"
    exit 0
  fi
  if [[ "$*" == *"ExecMainStartTimestamp"* ]]; then
    cat "${sb.startTimestampFile}"
    exit 0
  fi
fi
if [ "\${1:-}" = "--user" ] && [ "\${2:-}" = "restart" ]; then
  exit 0
fi
exit 0
`;
    const mockPgrep = `#!/usr/bin/env bash
set -euo pipefail
exit "$(cat "${sb.pgrepExitFile}")"
`;
    await writeExecutable(join(sb.bin, "systemctl"), mockSystemctl);
    await writeExecutable(join(sb.bin, "pgrep"), mockPgrep);

    // 1. Fresh install enables timer when systemd --user is available.
    const installV1 = runInstaller(sb, ["v0.1.0"]);
    expect(installV1.status, installV1.stderr).toBe(0);

    const systemdDir = join(sb.home, ".config", "systemd", "user");
    expect((await readdir(systemdDir)).sort()).toEqual([
      "add-kit-update.service",
      "add-kit-update.timer",
    ]);

    const log1 = await readFile(sb.systemctlLog, "utf8");
    expect(log1).toContain("--user daemon-reload");
    expect(log1).toContain("--user enable --now add-kit-update.timer");

    // 2. Active + busy (pgrep returns 0): activates v0.2.0 and defers restart.
    await writeFile(sb.systemctlLog, "", "utf8");
    await writeFile(sb.systemctlStateFile, "active", "utf8");
    await writeFile(sb.pgrepExitFile, "0", "utf8");
    await writeFile(sb.latestTagFile, "v0.2.0\n", "utf8");

    const upgradeBusy = runInstaller(sb, []);
    expect(upgradeBusy.status, upgradeBusy.stderr).toBe(0);
    expect(upgradeBusy.stdout).toContain("deferring restart");
    expect(await readlink(join(sb.home, ".local", "share", "add-kit", "current"))).toBe(
      "releases/v0.2.0",
    );
    expect(await readFile(sb.systemctlLog, "utf8")).not.toContain("restart add-kit.service");

    // 3. Next idle tick where ExecMainStartTimestamp predates current: restarts without re-downloading.
    const downloadsBeforeIdle = (await readGhDownloads(sb)).length;
    await writeFile(sb.systemctlLog, "", "utf8");
    await writeFile(sb.pgrepExitFile, "1", "utf8");
    await writeFile(sb.startTimestampFile, "2026-01-01 00:00:00 UTC", "utf8");

    const idleRetry = runInstaller(sb, []);
    expect(idleRetry.status, idleRetry.stderr).toBe(0);
    expect((await readGhDownloads(sb)).length).toBe(downloadsBeforeIdle);
    expect(await readFile(sb.systemctlLog, "utf8")).toContain("--user restart add-kit.service");

    // 4. Subsequent idle tick where ExecMainStartTimestamp is newer than current: no restart.
    await writeFile(sb.systemctlLog, "", "utf8");
    await writeFile(sb.startTimestampFile, "2099-01-01 00:00:00 UTC", "utf8");

    const idleUpToDate = runInstaller(sb, []);
    expect(idleUpToDate.status, idleUpToDate.stderr).toBe(0);
    expect(await readFile(sb.systemctlLog, "utf8")).not.toContain("restart add-kit.service");

    // 4b. Fallback to `ps -o etimes=` with a live PID when ExecMainStartTimestamp is empty.
    const currentLink = join(sb.home, ".local", "share", "add-kit", "current");
    await writeFile(sb.startTimestampFile, "", "utf8");

    await writeFile(sb.systemctlLog, "", "utf8");
    execFileSync("touch", ["-h", "-d", "+60 seconds", currentLink]);
    const psFallbackRestart = runInstaller(sb, []);
    expect(psFallbackRestart.status, psFallbackRestart.stderr).toBe(0);
    expect(await readFile(sb.systemctlLog, "utf8")).toContain("--user restart add-kit.service");

    await writeFile(sb.systemctlLog, "", "utf8");
    execFileSync("touch", ["-h", "-d", "-60 seconds", currentLink]);
    const psFallbackNoRestart = runInstaller(sb, []);
    expect(psFallbackNoRestart.status, psFallbackNoRestart.stderr).toBe(0);
    expect(await readFile(sb.systemctlLog, "utf8")).not.toContain("restart add-kit.service");

    // 5. Gracefully skips systemd --user timer enablement and is-active when unavailable (containers/CI).
    await writeFile(sb.systemctlLog, "", "utf8");
    await writeFile(sb.systemctlStateFile, "unavailable", "utf8");

    const noSystemd = runInstaller(sb, []);
    expect(noSystemd.status, noSystemd.stderr).toBe(0);
    expect(noSystemd.stdout).toContain("systemd --user is unavailable");
    expect(noSystemd.stderr).toBe("");
    const unavailableLog = await readFile(sb.systemctlLog, "utf8");
    expect(unavailableLog).not.toContain("enable --now");
    expect(unavailableLog).not.toContain("is-active");
  });

  it("rejects invalid release tags starting with '-' or '.'", async () => {
    const sb = await createSandbox();

    const leadingDot = runInstaller(sb, ["--no-timer", ".hidden"]);
    expect(leadingDot.status).not.toBe(0);
    expect(leadingDot.stderr).toContain("Invalid release tag");

    const leadingDash = runInstaller(sb, ["--no-timer", "--", "--injected"]);
    expect(leadingDash.status).not.toBe(0);
    expect(leadingDash.stderr).toContain("Invalid release tag");
  });
});
