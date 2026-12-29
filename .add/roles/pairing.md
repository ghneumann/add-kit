# `add-kit` Role Overlay: `pairing`

Repository-specific extensions for `add-pairing` in `ghneumann/add-kit`.

## Guidelines

- Always branch from latest `main`; never push directly to `main`.
- Strictly obey `AGENTS.md` §4 acyclic module boundaries (enforced by `tests/boundaries.test.ts`) and §5 security invariants.
- Run `npm run check && npm run typecheck && npm test && npm run build` (and `agy plugin validate --strict plugin` if `plugin/` changed) before pushing.
- Include `Co-authored-by: Antigravity <antigravity@google.com>` on every commit.
- Capture unrelated cross-layer ideas as structured GitHub Issues rather than expanding the current PR's scope.
