# Onboarding & Deployment Guide

Operational guide for installing and updating **`add-kit`** from GitHub Releases, onboarding repositories, running the dispatcher persistently with `systemd --user`, deploying on a headless Linux server, and enforcing the `agent-review` required check on `main`.

---

## 1. Installing & Updating `add-kit`

On Linux hosts with Node.js 22+ (on `PATH` or via `nvm` under `~/.nvm/versions/node/`) and an authenticated GitHub CLI (`gh auth login`), install the latest release in one command:

```bash
gh release download --repo ghneumann/add-kit -p install.sh -O - | bash
```

### Atomic XDG Install Layout

`scripts/install.sh` verifies `SHA256SUMS` before extracting, smoke-tests `dist/cli.js --version`, and installs everything under standard XDG paths (no `sudo` required, never touches `~/.config/add-kit/`):

| Path | Purpose |
| :--- | :--- |
| `~/.local/share/add-kit/releases/<tag>/` | Unpacked immutable release (CLI, `templates/`, `plugin/`, `scripts/`) |
| `~/.local/share/add-kit/current` | Atomic symlink pointing to `releases/<tag>` |
| `~/.local/bin/add-kit` | Executable wrapper pinning the resolved Node.js 22+ binary (immune to `nvm` shell switches) |
| `~/.local/bin/add-kit-update` | Symlink to `current/scripts/install.sh` |
| `~/.gemini/config/plugins/add-kit` | Symlink to `current/plugin` (keeps base role skills version-locked with the CLI) |
| `~/.config/systemd/user/add-kit-update.{service,timer}` | `systemd --user` auto-update units (installed unless `--no-timer` is passed) |

### Installer & Updater Flags

| Flag | Default | Purpose |
| :--- | :--- | :--- |
| `<tag>` | Latest release | Pin or roll back to a specific release tag (e.g. `v0.2.0`) |
| `--no-timer` | `false` | Skip installing/enabling `add-kit-update.timer` |
| `--keep <N>` | `3` | Number of release directories to retain (never prunes the active release) |
| `--repo <owner/repo>` | `ghneumann/add-kit` | GitHub repository to download releases from |
| `--force` | `false` | Re-download and reinstall the target tag even if already present |
| `--dry-run` | `false` | Print planned actions without modifying any files or `systemd` units |

### Manual Updates & Rollbacks

```bash
# Update to the latest GitHub Release
add-kit-update

# Pin or roll back to a specific release
add-kit-update v0.2.0

# Preview without making changes
add-kit-update --dry-run
```

### Automatic Updates (`add-kit-update.timer`)

Unless `--no-timer` is passed, the installer enables `add-kit-update.timer` (runs 5 minutes after boot and every 6 hours with a 15-minute randomized delay and `Persistent=true`). If `systemd --user` is unavailable (for example inside a container or CI), the installer skips enabling the timer and exits `0`.

```bash
systemctl --user status add-kit-update.timer
systemctl --user list-timers add-kit-update.timer
journalctl --user -u add-kit-update.service -f
systemctl --user disable --now add-kit-update.timer
```

**Idle-safe daemon restarts:** When `add-kit.service` is active and a new release is activated, `add-kit-update` checks whether `add-kit.service` has any active `agy` child processes. If a job is running, the restart is deferred cleanly (exit `0`). On the next idle timer tick, `add-kit-update` detects that the running `add-kit.service` process predates `~/.local/share/add-kit/current` and restarts it automatically.

---

## 2. Onboarding a Repository (`add-kit init`)

Scaffold starter templates into any target repository:

```bash
add-kit init /path/to/repos/<repo>
```

By default, `add-kit init` skips any file that already exists so custom configs are never clobbered. Pass `--force` (`-f`) to overwrite existing template files.

### Post-Init Checklist

1. **Customize `.add/config.yml`**: Adjust `setup`, `verification`, `models`, `timeouts`, `ciCheckName`, and `requiredReviewCheckName` for the target repository.
2. **Customize `.add/roles/*.md`**: Add repository-specific guardrails, architecture links, and review priorities.
3. **Merge `AGENTS.role-table.md`**: Copy the Role Directory table into the repository's `AGENTS.md`, then delete `AGENTS.role-table.md`.
4. **Commit and merge to the default branch**: For security, the dispatcher always loads `.add/config.yml` and `.add/roles/*.md` strictly from `origin/<defaultBranch>`, never from an unmerged PR branch.
5. **Install your 3 GitHub Apps** (`planner`, `implementer`, `reviewer`) on the repository.
6. **Register the repo locally** in `~/.config/add-kit/config.yaml`:

   ```yaml
   repos:
     - slug: "<owner>/<repo>"
       localPath: "/path/to/repos/<repo>"
       worktreesDir: "/path/to/worktrees/<repo>"
       antigravityProject: "<optional-project-name-or-id>"
       autoReviewOnCiGreen: true
       autoFixOnCiFailure: true
       maxAutoFixAttempts: 2
   ```

   Keep `worktreesDir` as a sibling directory **outside** `localPath`.
7. **Verify with `doctor`**:

   ```bash
   add-kit doctor
   ```

   Confirm all checks pass (local config, `agy --version`, `0600` key permissions, all 3 bot identities, local checkout path, and GitHub App repository access).

---

## 3. Running Persistently with `systemd --user`

A service unit template is included at [`templates/systemd/add-kit.service`](../templates/systemd/add-kit.service) (and installed under `~/.local/share/add-kit/current/templates/systemd/add-kit.service`). It runs `%h/.local/bin/add-kit start` so upgrades and rollbacks work without editing the unit file.

```bash
mkdir -p ~/.config/systemd/user
cp ~/.local/share/add-kit/current/templates/systemd/add-kit.service ~/.config/systemd/user/add-kit.service
systemctl --user daemon-reload
systemctl --user enable --now add-kit.service
```

Useful operational commands:

```bash
systemctl --user status add-kit.service
journalctl --user -u add-kit.service -f
systemctl --user restart add-kit.service
```

To keep the user service running even when you are not logged into an active desktop/SSH session:

```bash
loginctl enable-linger "$USER"
```

---

## 4. Linux Server Deployment Notes

Moving the dispatcher from a workstation to a dedicated Linux server requires no architectural changes:

- **Outbound-only polling (no open ports)**: The dispatcher polls GitHub over HTTPS and never listens on any inbound port or requires webhooks or public tunnels. Never attach a self-hosted GitHub Actions runner to a public repository.
- **Private key hygiene**: Store GitHub App `.pem` files outside git under `~/.config/add-kit/keys/` with directory mode `0700` and file mode `0600` (`chmod 700 ~/.config/add-kit/keys && chmod 600 ~/.config/add-kit/keys/*.pem`). `add-kit start` and `add-kit doctor` refuse overly permissive key files.
- **Antigravity CLI (`agy`) authentication**: Sign in to `agy` on the server under the service user's account and verify `agy --version` and a quick `agy -p` probe succeed inside the same environment as `systemd --user`.
- **Terminal sandbox (`--sandbox`)**: `add-kit` invokes `agy` with `--sandbox` (`nsjail` on Linux). Ensure user namespaces are permitted by the host kernel and that `NoNewPrivileges=false` is preserved in the `systemd` unit so `nsjail` can create isolated sandboxes.
- **Disk & concurrency sizing**: Each open PR gets a warm `git worktree` under `worktreesDir` (automatically pruned when the PR is merged or closed). Tune `maxConcurrentJobs` (default `2`) in `~/.config/add-kit/config.yaml` to match host CPU, RAM, and Google AI Pro quota limits.
- **State durability**: Local state is written atomically to `~/.local/state/add-kit/state.json` (comment watermarks, processed `comment_id`s, `conversation_id`s, open-PR worktrees, and bot ID caches).

---

## 5. Enabling `agent-review` as a Required Status Check on `main`

GitHub only lets you select a status check in Branch Protection or Repository Rulesets **after that check has been reported at least once** on the repository.

1. Run your first complete live PR lifecycle on an Issue:
   - Comment `/plan` → inspect `planner[bot]` plan comment
   - Comment `/implement` → `implementer[bot]` opens a normal PR (`Closes #N`)
   - Wait for `ci` to pass and `reviewer[bot]` to run (via `autoReviewOnCiGreen` or `/review`)
   - Optionally test `/fix` → re-review → squash-merge the PR as a human
   - Confirm the warm worktree under `worktreesDir` is automatically pruned after merge
2. In GitHub, open **Settings → Rules → Rulesets** (or **Branches → Branch protection rules**) for `main`:
   - Require a pull request before merging
   - Require linear history (squash merge)
   - Require status checks to pass before merging (strict / up-to-date branch) and add both:
     - **`ci`**
     - **`agent-review`** (attributed to `<prefix>-reviewer[bot]`)
3. Keep human merge authority: bots never push directly to `main` and never merge PRs.
