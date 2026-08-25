# Remoat Agent Instructions

## Delegation boundaries

Use subagents only when the user explicitly requests delegation or parallel work, or when an applicable higher-priority instruction requires it. Advisor review does not itself authorize or require spawning subagents.

When delegation is requested:

- retain product interpretation in the primary agent;
- define shared interfaces, file ownership, and acceptance criteria before spawning;
- avoid concurrent edits to the same files;
- assign one integration owner for shared composition files;
- have workers run only targeted tests and run project-wide verification once after integration.

## Project invariants

- Use the current repository, live process, installed OMP, and SQLite database as factual authority.
- Preserve owner plus `chat_id + thread_id` authorization and routing.
- Treat OMP prompt acknowledgement as non-terminal.
- Keep persistent state in SQLite; runtime queues and maps are execution-only.
- Validate canonical project paths before OMP spawn.
- Avoid duplicate Telegram pollers and unsafe daemon restarts.
- Use `corepack pnpm` for project commands.
- Preserve the working tree and never use destructive Git operations without explicit authorization.
