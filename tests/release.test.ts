import { readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";

const ROOT_DIR = resolve(import.meta.dirname, "..");

interface ExtraFileEntry {
  type?: unknown;
  path?: unknown;
  jsonpath?: unknown;
}

interface ReleasePleasePackageConfig {
  "release-type"?: unknown;
  "include-component-in-tag"?: unknown;
  "extra-files"?: ExtraFileEntry[];
}

interface ReleasePleaseConfig {
  packages?: Record<string, ReleasePleasePackageConfig>;
}

interface WorkflowStep {
  id?: unknown;
  if?: unknown;
  uses?: unknown;
  run?: unknown;
}

interface WorkflowDefinition {
  on?: {
    push?: {
      branches?: unknown;
    };
    workflow_dispatch?: unknown;
  };
  permissions?: {
    contents?: unknown;
    "pull-requests"?: unknown;
  };
  jobs?: Record<
    string,
    {
      steps?: WorkflowStep[];
    }
  >;
}

describe("release configuration and workflow", () => {
  it("keeps package.json, plugin/plugin.json, and .release-please-manifest.json in sync", async () => {
    const pkg = JSON.parse(await readFile(resolve(ROOT_DIR, "package.json"), "utf8")) as {
      version?: unknown;
    };
    const plugin = JSON.parse(
      await readFile(resolve(ROOT_DIR, "plugin", "plugin.json"), "utf8"),
    ) as {
      version?: unknown;
    };
    const manifest = JSON.parse(
      await readFile(resolve(ROOT_DIR, ".release-please-manifest.json"), "utf8"),
    ) as Record<string, unknown>;

    expect(typeof pkg.version).toBe("string");
    expect((pkg.version as string).length).toBeGreaterThan(0);
    expect(plugin.version).toBe(pkg.version);
    expect(manifest["."]).toBe(pkg.version);
  });

  it("configures release-please to bump plugin/plugin.json alongside package.json", async () => {
    const config = JSON.parse(
      await readFile(resolve(ROOT_DIR, "release-please-config.json"), "utf8"),
    ) as ReleasePleaseConfig;

    const rootPkg = config.packages?.["."];
    expect(rootPkg).toBeDefined();
    expect(rootPkg?.["release-type"]).toBe("node");
    expect(rootPkg?.["include-component-in-tag"]).toBe(false);
    expect(rootPkg?.["extra-files"]).toContainEqual({
      type: "json",
      path: "plugin/plugin.json",
      jsonpath: "$.version",
    });
  });

  it("defines a valid release workflow with packaging, verification, and asset upload", async () => {
    const raw = await readFile(resolve(ROOT_DIR, ".github", "workflows", "release.yml"), "utf8");
    const workflow = parseYaml(raw) as WorkflowDefinition;

    expect(workflow.on?.push?.branches).toEqual(["main"]);
    expect("workflow_dispatch" in (workflow.on ?? {})).toBe(true);
    expect(workflow.permissions).toEqual({
      contents: "write",
      "pull-requests": "write",
    });

    const steps = workflow.jobs?.release?.steps ?? [];
    expect(steps.length).toBeGreaterThan(0);

    expect(
      steps.some(
        (step) =>
          typeof step.uses === "string" &&
          step.uses.startsWith("googleapis/release-please-action@"),
      ),
    ).toBe(true);
    expect(steps.some((step) => step.uses === "actions/checkout@v7")).toBe(true);
    expect(steps.some((step) => step.uses === "actions/setup-node@v7")).toBe(true);

    const runScripts = steps
      .map((step) => (typeof step.run === "string" ? step.run : ""))
      .join("\n");

    expect(runScripts).toContain("npm ci --omit=dev");
    expect(runScripts).toContain("sha256sum");
    expect(runScripts).toContain("--version");
    expect(runScripts).toContain("gh release upload");
    expect(runScripts).toMatch(/\$\{STAGE_DIR\}\/scripts\/install\.sh/);
    expect(runScripts).toMatch(/\$\{ARTIFACTS_DIR\}\/install\.sh/);
  });

  it("ships executable scripts/install.sh and valid systemd user unit templates", async () => {
    const installStats = await stat(resolve(ROOT_DIR, "scripts", "install.sh"));
    expect(installStats.mode & 0o111).not.toBe(0);

    const addKitService = await readFile(
      resolve(ROOT_DIR, "templates", "systemd", "add-kit.service"),
      "utf8",
    );
    expect(addKitService).toContain("ExecStart=%h/.local/bin/add-kit start");
    expect(addKitService).not.toContain("%h/repos/add-kit");

    const updateService = await readFile(
      resolve(ROOT_DIR, "templates", "systemd", "add-kit-update.service"),
      "utf8",
    );
    expect(updateService).toContain("Type=oneshot");
    expect(updateService).toContain("ExecStart=%h/.local/bin/add-kit-update");
    expect(updateService).toContain(
      'Environment="PATH=%h/.local/bin:/usr/local/bin:/usr/bin:/bin"',
    );

    const updateTimer = await readFile(
      resolve(ROOT_DIR, "templates", "systemd", "add-kit-update.timer"),
      "utf8",
    );
    expect(updateTimer).toContain("OnBootSec=5m");
    expect(updateTimer).toContain("OnUnitActiveSec=6h");
    expect(updateTimer).toContain("RandomizedDelaySec=15m");
    expect(updateTimer).toContain("Persistent=true");
  });
});
