# ADR 0001: Release Distribution and Auto-Update

- **Status:** Accepted
- **Date:** 2026-12-29
- **Context:** Issue #12 (Part 1 of 2)

## Context

`add-kit` currently requires running directly from a local git checkout (`node dist/cli.js ...`) and hardcodes `VERSION = "0.1.0"` in `src/cli.ts` separately from `package.json` and `plugin/plugin.json`.

To support single-command installation and automated release-gated updates on Linux workstations and headless servers without publishing to a public software registry, we need:

1. A single source of truth for the package and CLI version.
2. Automated SemVer release management that keeps `package.json` and `plugin/plugin.json` synchronized.
3. Self-contained release artifacts that do not require building TypeScript or installing dev dependencies on target hosts.
4. A safe local installation layout and auto-update mechanism that will not interrupt in-flight `agy` agent runs.

## Decisions

### 1. Private-Friendly Distribution Channel (GitHub Releases)

Publish versioned release artifacts to **GitHub Releases** on this repository and fetch them using authenticated `gh` CLI calls. We deliberately do **not** publish to public `npmjs.org`, GitHub Packages, or Fedora RPM/COPR.

- Works identically for private and public repositories using existing `gh` credentials.
- Avoids introducing a separate package registry token or packaging ecosystem.
- Release workflows authenticate solely with the built-in `GITHUB_TOKEN` (no custom PATs).

### 2. Automated SemVer and Version Synchronization (`release-please`)

- **`package.json`** is the single source of truth for the version. `src/cli.ts` reads `package.json`'s `version` field at runtime (resolved relative to `import.meta.url`), so both `tsx`/Vitest execution from `src/` and compiled Node execution from `dist/` (including symlinked install paths) report the exact same version.
- **`release-please`** (`release-please-config.json` and `.release-please-manifest.json`) automates Release PRs, `CHANGELOG.md`, git tags (`vX.Y.Z`), and GitHub Releases from Conventional Commits on `main`.
- An `extra-files` JSON updater (`jsonpath: "$.version"`) keeps `plugin/plugin.json` bumped in lockstep with `package.json` on every Release PR.
- A single workflow (`.github/workflows/release.yml`) runs on `push` to `main` and `workflow_dispatch` with minimal permissions (`contents: write`, `pull-requests: write`). It runs `googleapis/release-please-action` and, only when a new release is created, checks out the created release tag, verifies, packages, smoke-tests, and uploads the release assets.

### 3. Self-Contained Release Tarball with Pre-Bundled Pure-JS `node_modules`

All 4 runtime dependencies (`@octokit/app`, `@octokit/rest`, `yaml`, `zod`) are pure JavaScript/ESM with zero native addons. As a standing constraint, runtime dependencies must remain pure JS/ESM so a single architecture-independent tarball runs on any Linux host with Node.js 22+.

When a release tag is created, `.github/workflows/release.yml`:

1. Runs full verification on the release tag: `npm ci`, `npm run check`, `npm run typecheck`, `npm test`, `npm run build`, and validates that `plugin/plugin.json` is valid JSON matching `package.json`'s version (and the release version).
2. Assembles a clean staging directory containing:
   - `dist/`
   - `templates/`
   - `plugin/`
   - `scripts/install.sh` (when present)
   - `package.json`
   - `package-lock.json`
3. Runs `npm ci --omit=dev` inside the staging directory so production `node_modules/` are pre-bundled.
4. Packs `add-kit-<tag>.tar.gz` with a flat root layout (unpacking directly populates the release directory) and generates `SHA256SUMS` using bare filenames (`sha256sum add-kit-<tag>.tar.gz > SHA256SUMS`) so `sha256sum -c SHA256SUMS` works cleanly on Linux without extra flags.
5. Verifies `SHA256SUMS`, rejects forbidden entries (`.git/`, `.env`, `*.pem`), extracts the tarball into an isolated temporary directory, and smoke-tests `node <staging>/dist/cli.js --version` against the expected release version.
6. Uploads `add-kit-<tag>.tar.gz`, `SHA256SUMS`, and (when present) `install.sh` to the GitHub Release via `gh release upload <tag> ... --clobber`.

Security hygiene: `.git/`, `.env`, `.pem`, and local configuration files are never included in the release tarball.

### 4. Local XDG Atomic-Symlink Install Layout (Part 2)

The follow-up installer will install unpacked releases under standard XDG directories:

- `~/.local/share/add-kit/releases/<tag>/` — unpacked immutable release directories.
- `~/.local/share/add-kit/current` → `releases/<tag>` — active release symlink swapped atomically (temp symlink + `mv -T`).
- `~/.local/bin/add-kit` — thin wrapper that verifies Node.js 22+ and executes `exec node ~/.local/share/add-kit/current/dist/cli.js "$@"`.
- `~/.local/bin/add-kit-update` — checks the latest GitHub Release via `gh`, downloads the tarball and `SHA256SUMS`, verifies `sha256sum -c`, unpacks into `releases/<tag>`, atomically swaps `current`, and retains prior releases for rollback.
- `~/.gemini/config/plugins/add-kit` → `~/.local/share/add-kit/current/plugin` — keeps the global Antigravity plugin automatically synced with the active release.

### 5. `systemd --user` Auto-Update Timer and Idle-Safe Daemon Restart (Part 2)

- A `systemd --user` timer (`add-kit-update.timer` + `add-kit-update.service`) periodically invokes `add-kit-update`.
- After swapping `current` to a new release, `add-kit-update` restarts `add-kit.service` only when the dispatcher is idle (no active dispatched `agy` jobs / worktree executions), or defers/drains cleanly so in-flight agent runs are never interrupted mid-execution.

## Alternatives Considered

- **Public `npmjs.org` registry:** Exposes the package publicly and requires npm publishing credentials, which conflicts with the private-friendly goal.
- **GitHub Packages (npm):** Requires additional `.npmrc` token configuration on every target host and still needs a separate mechanism for `templates/`, `plugin/`, and `install.sh`.
- **Fedora RPM / COPR:** Adds distro-specific packaging overhead and limits portability across non-Fedora Linux hosts.
- **`git pull && npm run build` on target hosts:** Requires git checkouts, dev dependencies, and build tooling on servers, and risks leaving a partial build on failure instead of an atomic symlink swap.

## Consequences and Phased Delivery

- **Positive:** Single version source of truth; reproducible verified tarballs with checksum verification; zero runtime build step on target hosts; atomic upgrades and trivial rollback; works privately via `gh`.
- **Constraint:** Runtime dependencies must stay pure JS/ESM (no native addons). Target hosts must have Node.js 22+ and `gh` authenticated to read releases.
- **Phased delivery:**
  - **Part 1 (Issue #12):** This ADR, dynamic CLI version reading in `src/cli.ts`, `release-please` configuration, and `.github/workflows/release.yml` tarball packaging and asset upload.
  - **Part 2 (follow-up):** `scripts/install.sh`, `add-kit-update`, and `systemd --user` timer units with idle-safe daemon restarts.
