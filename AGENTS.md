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

## Natural-language features in LINE

- For new or changed conversational features, route intent through the shared Gemini Decisions request in `src/application/decisions/route-conversation.ts`. Reuse an existing question or add a bounded choice in `src/application/prompts/decisions.ts`. Do not gate natural requests on exact phrases, keywords, particles or regexes, or add a separate model call just to classify one feature. Use the existing tool planner for detail selection and complex requests.
- For assistance and proactive suggestions, infer the goal and use available evidence before asking the family. When the answer falls short, propose a concrete way to close the gap and explain what it would resolve. Ask only for a decision or missing fact that materially changes the outcome. A proposal never grants permission to act or share data.
- Keep structured inputs (signed postbacks, attachments, explicit commands and sensitive form fields), value parsing, authorization, validation, calculations and confirmation in code. Decisions selects intent only. Keep raw ledger rows and attachments out of conversation prompts. The exact reply already sent to the allowed family LINE group, including displayed amounts, belongs in the conversation and can be read by the family assistant (ADR-0067). Recheck live data for current values. A low-confidence or failed classification cannot authorize disclosure or a write.

## Self-review for Codex and improvement generation

- When a failure occurs, avoid optimizing for the failing example alone. Before editing, trace the end-to-end flow, identify the root cause and check which other features share it. Choose the simplest fix that addresses the whole class of failures. Verify it against the original case and a different case that should keep working.
- In local Codex sessions, review the actual diff before delivery without waiting for a separate request. Include staged changes and relevant new files. Preserve unrelated edits. Compare behavior to the request, callers and tests. Fix concrete findings, rerun affected checks and review the resulting changes.
- For feature additions and bug fixes, check the Decisions route with paraphrases, omitted words, unmentioned bot requests, family chatter, conflicting intents and classifier failure. Reject fixes that only add another trigger phrase. Exercise the actual LINE path and distinguish fixed classifier fixtures from live evaluations.
- For LLM changes, inspect explicit and inferred requests, Decisions routing, thread isolation, recipient confidence thresholds, family handoff within the same group, independent LINE confirmation for deletion or overwrite, unsend before commit, target versions, user-message provenance and LINE/MCP identity boundaries. Keep undisclosed balances and execution approval out of model tools. Check malformed outputs, timeouts and Gateway budgets.
- For LLM or agent behavior changes, capture a local baseline before editing when practical, then compare using `pnpm eval:agent` as documented in docs/improvements.md. Report per-case regressions, fix the implementation and rerun. Never copy real messages, model outputs or credentials into evaluation cases.
- Use synthetic regression cases with observable outcomes. Distinguish mocked checks from actual model evaluations. Report findings fixed, remaining issues and checks run. Local review uses the current session without triggering Actions or extra API calls. Actions uses the bounded loop in docs/improvements.md.

## Retiring behavior

- Keep one current implementation. Unless compatibility is explicitly requested or still required by an active consumer, remove superseded routes, modes, settings, prompts and UI together. Update documentation, examples and tests for the current contract. Check callers, external integrations and stored links before retiring an interface.
- Treat stored data independently. Never discard or broaden access to existing records as a side effect of cleanup. Use an idempotent, verified one-time migration when needed. Record completion and avoid recurring scans or permanent fallback reads. Preserve provenance, deletion, expiry, replay protection and authorization.
- During self-review, identify any parallel paths retained, their active consumer and their removal condition. See docs/compatibility-cleanup.md for the family Worker rollout.
