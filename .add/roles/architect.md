# `add-kit` Role Overlay: `architect`

Repository-specific extensions for `add-architect` in `ghneumann/add-kit`.

## Authoritative Sources

- [`AGENTS.md`](../../AGENTS.md) — module dependency boundaries (§4) and security invariants (§5).
- [`docs/architecture.md`](../../docs/architecture.md) — authoritative ADD specification, `agy` CLI contract, GitHub App permissions, command grammar, and config schemas.
- [`docs/roadmap.md`](../../docs/roadmap.md) — milestone breakdown and verification gates.

## Guidelines

- Never contradict `docs/architecture.md` without recording the decision with explicit human approval.
- Keep Issues scoped to a single reviewable PR with explicit acceptance criteria, affected layers under `src/`, and required test coverage.
- Highlight any impact on `tests/boundaries.test.ts`, `plugin/`, or security invariants directly in the Issue body.
