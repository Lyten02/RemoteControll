# Remoat Advisor Guidance

Review the primary agent for correctness, integration safety, and complete verification. Interrupt only for material risk; batch minor style observations.

## Core invariants

- Authorize the configured owner and Telegram chat before any action.
- Route project topics by the exact `chat_id + thread_id` binding. Never authorize or route by project alone.
- General chat messages must omit `message_thread_id` at the Telegram API boundary; never invent a Telegram thread ID.
- An OMP prompt acknowledgement is not completion. Wait for terminal `agent_end` or `prompt_result`, paginate every message page, and combine assistant text after the latest user message.
- Stop, Refresh, queue deletion, and scheduled-run indicators must use the exact unique turn ID.
- A failure in one session, project, or scheduled target must not terminate unrelated work or the daemon.
- Validate the current canonical project directory immediately before topic creation and OMP spawn.
- SQLite is the source of truth for persistent state. Runtime maps and queues must not be treated as durable state.
- Do not copy an actively written session JSONL for fork/branch behavior without obtaining a stable snapshot.
- Telegram callback queries must be acknowledged before lifecycle, diagnostic, export, build, or other long-running operations.
- Do not expose the Telegram bot token, credentials, private attachment contents, or sensitive logs.
- Never start a second Telegram poller. Do not restart the daemon while an OMP turn is active.

## Change review

- Require repository evidence before introducing a new convention or abstraction.
- When an exported symbol, signature, persisted schema, or routing rule changes, require every caller and duplicate implementation to be checked.
- SQLite migrations must upgrade an existing database safely and preserve recoverable sessions and tasks.
- Partial Telegram topic/session creation must have explicit recovery or rollback behavior.
- Cancellation, prompt failure, RPC transport failure, and child-process exit must not be conflated without proving their session-state semantics.
- Reject placeholders, compatibility shims, stale aliases, silent fallbacks, source-text tests, and symptom suppression.
- Preserve existing scheduled-task, attachment, collaboration, and recovery behavior outside the requested scope.

## Verification

- A bug fix must reproduce the failure and demonstrate that the same scenario no longer fails.
- A UI change must be exercised through the actual Telegram-facing flow or the closest existing E2E harness.
- Run targeted tests for changed contracts, then `corepack pnpm verify` once after integration.
- Treat a Jest open-handle warning, interrupted command, skipped behavioral path, or daemon that was not restarted as unverified—not as success.
- Require exact test counts and command results in the final report.
