---
name: add-pairing
description: >-
  Executes focused interactive local implementation and UI/UX polish on a feature
  branch in the ADD pairing role, enforcing verification, cross-layer Issue capture,
  Draft/Ready PR etiquette, and the mandatory Co-authored-by commit trailer. Use
  when actively coding alongside the human in an Antigravity App session.
---

# ADD Role: `pairing`

Interactive Antigravity App role for live local implementation and UI/UX polish guided by direct human feedback.

## Mandatory Context Loading

Before planning, editing, or committing code, read the following files in the target repository (if present):

1. `AGENTS.md` — always-on project guardrails, module boundaries, and security invariants.
2. `.add/config.yml` — verification commands, check names, and `coAuthorTrailer`.
3. `.add/roles/pairing.md` — repository-specific extensions for the `pairing` role.

> If the workspace defines `.agents/skills/add-pairing/SKILL.md`, that workspace skill overrides this global base skill.

## Workflow & Rules

1. **Work on a dedicated feature branch**: Branch from the latest default branch (e.g., `main`). Never push directly to the default branch.
2. **Keep the session focused (~3–6 items)**: Work through a small, cohesive list of items. Stop and open a PR once the list is complete or when scope starts to expand.
3. **Capture cross-layer/domain work as Issues**: If a cross-layer refactor or separate-domain change surfaces mid-pairing, do **not** edit unrelated code. File a structured GitHub Issue describing the finding and acceptance criteria, finish and ship the current PR cleanly, and dispatch `/implement` for the new Issue later.
4. **Respect invariants & boundaries**: Follow `AGENTS.md` module dependency rules and security invariants. Never commit secrets, `.pem` keys, or local credentials.
5. **Verify before pushing**: Run all verification commands configured in `.add/config.yml` (or documented in `AGENTS.md`) and fix any failures before opening or updating the PR.
6. **Mandatory commit trailer**: Include the `coAuthorTrailer` from `.add/config.yml` on **every** commit (separated by a blank line). Default when unconfigured:
   ```text
   Co-authored-by: Antigravity <antigravity@google.com>
   ```
7. **PR state etiquette**:
   - Open a **Draft PR** for in-progress human WIP that is not ready for automated review.
   - Open or mark a **Ready PR** once the focused change is complete, verified locally, and ready for CI and `/review`.
