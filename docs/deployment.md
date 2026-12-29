# Onboarding & Deployment Guide

Operational guide for onboarding repositories into **`add-kit`**, running the dispatcher persistently with `systemd --user`, deploying on a headless Linux server, and enforcing the `agent-review` required check on `main`.

---

## 1. Onboarding a Repository (`add-kit init`)

Build `add-kit` once (`npm ci && npm run build`) and scaffold starter templates into any target repository:

```bash
node dist/cli.js init /path/to/repos/<repo>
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
   node dist/cli.js doctor
   ```

   Confirm all checks pass (local config, `agy --version`, `0600` key permissions, all 3 bot identities, local checkout path, and GitHub App repository access).

---

## 2. Running Persistently with `systemd --user`

An example service unit is included at [`templates/systemd/add-kit.service`](../templates/systemd/add-kit.service).

```bash
mkdir -p ~/.config/systemd/user
cp templates/systemd/add-kit.service ~/.config/systemd/user/add-kit.service
```

Edit `~/.config/systemd/user/add-kit.service` so `WorkingDirectory`, `PATH`, and `ExecStart` match your local `node`, `agy`, and `add-kit` paths (check `which node` and `which agy`). Then reload and enable:

```bash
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

## 3. Linux Server Deployment Notes

Moving the dispatcher from a workstation to a dedicated Linux server requires no architectural changes:

- **Outbound-only polling (no open ports)**: The dispatcher polls GitHub over HTTPS and never listens on any inbound port or requires webhooks or public tunnels. Never attach a self-hosted GitHub Actions runner to a public repository.
- **Private key hygiene**: Store GitHub App `.pem` files outside git under `~/.config/add-kit/keys/` with directory mode `0700` and file mode `0600` (`chmod 700 ~/.config/add-kit/keys && chmod 600 ~/.config/add-kit/keys/*.pem`). `add-kit start` and `add-kit doctor` refuse overly permissive key files.
- **Antigravity CLI (`agy`) authentication**: Sign in to `agy` on the server under the service user's account and verify `agy --version` and a quick `agy -p` probe succeed inside the same environment as `systemd --user`.
- **Terminal sandbox (`--sandbox`)**: `add-kit` invokes `agy` with `--sandbox` (`nsjail` on Linux). Ensure user namespaces are permitted by the host kernel and that `NoNewPrivileges=false` is preserved in the `systemd` unit so `nsjail` can create isolated sandboxes.
- **Disk & concurrency sizing**: Each open PR gets a warm `git worktree` under `worktreesDir` (automatically pruned when the PR is merged or closed). Tune `maxConcurrentJobs` (default `2`) in `~/.config/add-kit/config.yaml` to match host CPU, RAM, and Google AI Pro quota limits.
- **State durability**: Local state is written atomically to `~/.local/state/add-kit/state.json` (comment watermarks, processed `comment_id`s, `conversation_id`s, open-PR worktrees, and bot ID caches).

---

## 4. Enabling `agent-review` as a Required Status Check on `main`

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
