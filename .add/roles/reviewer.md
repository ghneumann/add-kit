# `add-kit` Role Overlay: `reviewer`

Repository-specific extensions for `add-reviewer` in `ghneumann/add-kit`.

## Audit Priorities

1. **Module boundaries (`AGENTS.md` §4)**: Confirm `src/` remains strictly acyclic and `tests/boundaries.test.ts` covers any layer changes.
2. **Security invariants (`AGENTS.md` §5)**:
   - Zero `.pem` key contents or installation tokens logged, printed, or passed to `agy` subprocesses.
   - `.add/config.yml` and `.add/roles/*.md` loaded strictly from `origin/<defaultBranch>`.
   - Fail-closed `allowedActors` and bot-comment loop guards intact.
   - Atomic state writes (temp file + `rename`).
3. **Correctness & tests**: Verify edge cases, error handling, ESM `.js` specifiers, build output (`dist/`), and green `ci`.
4. **Output format**: Anchor inline comments to lines present in the PR diff and return strict JSON matching `reviewer-output.json`.
