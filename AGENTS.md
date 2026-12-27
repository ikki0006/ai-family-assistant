# Repository instructions

- In local Codex sessions, run `pnpm adr:context <paths...>` with relevant paths in priority order before editing. For boundary changes or missing context, consult only relevant entries in `docs/adr/README.md` and their current decisions. Follow superseding records. Add an ADR only for significant structural, security, quality or hard-to-reverse decisions. For routine tuning, update specs and tests.
- Use pnpm. Do not create npm or Yarn lockfiles.
- Use `src/presentation/router` for HTTP handlers.
- Application code must not depend on framework, runtime, or AI SDK types. DB access belongs in repositories. Recurrence rules live in domain/reminders (ADR-0015); see ADR-0005 for the planned inferred database types.
- Put layer-independent shared definitions in `src/core`. Core must not depend on other layers or external packages. Future domain code may depend on core; application may depend on domain and core.
- Wire concrete implementations in `src/bootstrap` using explicit dependency injection.
- Keep changes small. Preserve the allowed family group boundary and use the shared budget-controlled AI Gateway for all inference. D1 stores deduplication IDs and collection configuration. Never commit household schedules or addresses. Keep conversation models in application/conversation, default prompts in application/prompts, Sessions and runtime dependencies in adapters/bootstrap. Answers must not depend on compaction. Memory facts require user-message provenance.
- Use `pnpm check` for read-only checks and `pnpm fix` for explicit fixes. Preserve existing tests and assertions. Avoid suppressions and direct networking in inner layers. Fix lint/type errors and rerun checks before delivery.
- Before delivering executable changes, run `pnpm verify` when dependencies are available and report any unavailable checks.
- Keep real conversations, credentials, Terraform state, and local environment files out of Git.

## Self-review for Codex and improvement generation

- In local Codex sessions, review the actual diff before delivery without waiting for a separate request. Include staged changes and relevant new files. Preserve unrelated edits. Compare behavior to the request, callers and tests. Fix concrete findings, rerun affected checks and review the resulting changes.
- For LLM changes, inspect explicit and inferred requests, Decisions routing, thread isolation, recipient confidence thresholds, family handoff within the same group, independent LINE confirmation for deletion or overwrite, unsend before commit, target versions, user-message provenance and LINE/MCP identity boundaries. Keep personal balances and execution approval out of model tools. Check malformed outputs, timeouts and Gateway budgets.
- For LLM or agent behavior changes, capture a local baseline before editing when practical, then compare using `pnpm eval:agent` as documented in docs/improvements.md. Report per-case regressions, fix the implementation and rerun. Never copy real messages, model outputs or credentials into evaluation cases.
- Use synthetic regression cases with observable outcomes. Distinguish mocked checks from actual model evaluations. Report findings fixed, remaining issues and checks run. Local review uses the current session without triggering Actions or extra API calls. Actions uses the bounded loop in docs/improvements.md.

## Retiring behavior

- Keep one current implementation. Unless compatibility is explicitly requested or still required by an active consumer, remove superseded routes, modes, settings, prompts and UI together. Update documentation, examples and tests for the current contract. Check callers, external integrations and stored links before retiring an interface.
- Treat stored data independently. Never discard or broaden access to existing records as a side effect of cleanup. Use an idempotent, verified one-time migration when needed. Record completion and avoid recurring scans or permanent fallback reads. Preserve provenance, deletion, expiry, replay protection and authorization.
- During self-review, identify any parallel paths retained, their active consumer and their removal condition. See docs/compatibility-cleanup.md for the family Worker rollout.
