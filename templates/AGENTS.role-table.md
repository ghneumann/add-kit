## Role Directory

When starting an interactive or dispatched session, read the matching role overlay under `.add/roles/` if present (in addition to `AGENTS.md` and `.add/config.yml`):

| Role | Surface | Project Extension | Purpose |
| :--- | :--- | :--- | :--- |
| `architect` | Interactive (Antigravity App) | `.add/roles/architect.md` | Design specs, ADRs, Issue creation/grooming |
| `pairing` | Interactive (Antigravity App) | `.add/roles/pairing.md` | Live local implementation (`Co-authored-by:` required) |
| `planner` | Dispatched (`/plan`) | `.add/roles/planner.md` | Read-only Issue planning comments |
| `implementer` | Dispatched (`/implement`, `/fix`) | `.add/roles/implementer.md` | Worktree execution, tests, PRs & fixes |
| `reviewer` | Dispatched (`/review`) | `.add/roles/reviewer.md` | Fresh read-only PR Review + `agent-review` Check Run |
