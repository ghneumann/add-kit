# `add-kit`

Reusable toolkit for **Agent-Driven Development (ADD)**: a GitHub-driven multi-agent workflow powered by **3 distinct GitHub Apps**, a lightweight **multi-repo polling dispatcher**, and the **Antigravity CLI (`agy`)** running on a **Google AI Pro** subscription without API keys.

## Components

1. **Dispatcher Daemon (`src/`)** — Polls configured GitHub repositories for explicit line-1 commands (`/plan`, `/implement`, `/fix`, `/review`, `/cancel`), enforces a local `allowedActors` allowlist, isolates execution in sibling `git worktree` checkouts, invokes `agy -p` with session resume and `--sandbox`, and publishes formal PR Reviews alongside an `agent-review` Check Run.
2. **Global Antigravity Plugin (`plugin/`)** — Shared base skills for all 5 roles across both interactive Antigravity App chats and headless `agy -p` runs.
3. **Starter Templates (`templates/`)** — Drop-in `.add/config.yml`, `.add/roles/*.md`, generic Issue/PR templates, an `AGENTS.md` role-table snippet, and `systemd --user` service/timer units for onboarding repositories and running/updating persistently.
4. **Release Installer & Auto-Updater (`scripts/install.sh`)** — One-line XDG installer pinning Node.js 22+, atomically flipping `current`, linking the global plugin, and configuring an idle-safe `systemd --user` auto-update timer.

## Roles

| Role | Surface | Identity | Purpose |
| :--- | :--- | :--- | :--- |
| **`architect`** | Interactive (Antigravity App) | Human | Design discussions, architecture specs, ADRs, and Issue creation/grooming |
| **`pairing`** | Interactive (Antigravity App) | Human + `Co-authored-by:` | Live local implementation and UI/UX polish |
| **`planner`** | Dispatched (`/plan`) | `<prefix>-planner[bot]` | Read-only Issue analysis and implementation plan comments |
| **`implementer`** | Dispatched (`/implement`, `/fix`) | `<prefix>-implementer[bot]` | Worktree execution, verification, PRs, and fixes |
| **`reviewer`** | Dispatched (`/review`) | `<prefix>-reviewer[bot]` | Fresh read-only PR audit, formal Review, and `agent-review` Check Run |

## Prerequisites

- **Node.js 22+** (on `PATH` or installed via `nvm` under `~/.nvm/versions/node/`)
- **GitHub CLI (`gh`)** authenticated (`gh auth login`) for release downloads and updates
- **Antigravity CLI (`agy`)** installed and signed in with a Google AI Pro account
- **3 GitHub Apps** created under your account (`planner`, `implementer`, `reviewer`) with webhooks disabled and private keys stored outside version control (see [`docs/architecture.md`](./docs/architecture.md))

## Quickstart

### 1. Install `add-kit` (One-Line Installer)

Install the latest GitHub Release (CLI, `templates/`, global Antigravity `plugin/`, and `systemd --user` auto-update timer):

```bash
gh release download --repo ghneumann/add-kit -p install.sh -O - | bash
```

This installs under `~/.local/share/add-kit/` with an atomic `current` symlink, creates `~/.local/bin/add-kit` and `~/.local/bin/add-kit-update`, links `~/.gemini/config/plugins/add-kit`, and enables `add-kit-update.timer` when `systemd --user` is available. Ensure `~/.local/bin` is on your `PATH`.

Open a fresh Antigravity App chat to confirm all 5 base role skills (`add-architect`, `add-pairing`, `add-planner`, `add-implementer`, `add-reviewer`) are discovered.

### 2. Onboard a Repository

```bash
# Scaffold .add/, .github/ templates, and AGENTS.role-table.md into a target repo
add-kit init /path/to/repos/<repo>
```

Customize `.add/config.yml` and `.add/roles/*.md`, merge `AGENTS.role-table.md` into the repo's `AGENTS.md`, and merge those files to the default branch.

### 3. Verify & Run the Dispatcher

```bash
# Verify local config, key permissions (0600), agy CLI, and 3-App GitHub access
add-kit doctor

# Start the polling dispatcher in the foreground
add-kit start
```

### Updating, Rolling Back & Auto-Update Timer

```bash
# Manually update to the latest release
add-kit-update

# Pin or roll back to a specific release tag
add-kit-update v0.2.0

# Inspect or disable the automatic update timer (runs every 6 hours)
systemctl --user status add-kit-update.timer
systemctl --user disable --now add-kit-update.timer
```

### Installing from Source (Contributors)

```bash
npm ci
npm run build
mkdir -p ~/.gemini/config/plugins
ln -sfn "$(pwd)/plugin" ~/.gemini/config/plugins/add-kit
agy plugin validate --strict plugin
node dist/cli.js doctor
```

For persistent background execution via `systemd --user`, installer flags, Linux server deployment notes, and enabling `agent-review` as a required check on `main`, see [`docs/deployment.md`](./docs/deployment.md).

## Documentation

- [`AGENTS.md`](./AGENTS.md) — Guardrails, module boundaries, security invariants, and role directory.
- [`docs/architecture.md`](./docs/architecture.md) — Complete specification: architecture, roles, GitHub App permissions, command grammar, `agy` contract, and configuration schemas.
- [`docs/adr/0001-release-distribution-and-auto-update.md`](./docs/adr/0001-release-distribution-and-auto-update.md) — Release distribution, XDG atomic-symlink layout, and auto-update design.
- [`docs/deployment.md`](./docs/deployment.md) — Release installation, auto-updates, repository onboarding (`add-kit init`), `systemd --user` setup, Linux server notes, and enforcing `agent-review` on `main`.
- [`docs/roadmap.md`](./docs/roadmap.md) — Ordered implementation milestones (`M0`–`M4`).

## Status

- **Milestone 0** — Repository scaffold & CI.
- **Milestone 1** — Global Antigravity plugin & 5 base role skills.
- **Milestone 2** — Dispatcher core (`config`, `commands`, `state`, `github`, `add-kit doctor`).
- **Milestone 3** — Execution engine, `WorktreeExecutor`, and multi-repo polling dispatcher.
- **Milestone 4** — Starter templates (`templates/`), `add-kit init`, repo dogfooding, and `systemd --user` / deployment docs.
