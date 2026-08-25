type JsonMap = Record<string, unknown>;
function object(value: unknown): JsonMap | undefined { return value && typeof value === "object" ? value as JsonMap : undefined; }
function contentText(content: unknown): string[] {
  if (!Array.isArray(content)) return [];
  return content.flatMap((item) => { const part = object(item); return part?.type === "text" && typeof part.text === "string" ? [part.text] : []; });
}

export interface AssistantFailure {
  message: string;
  stack?: string;
  status?: string | number;
  id?: string | number;
}
export interface AssistantOutcome { text?: string; error?: AssistantFailure }

function scalar(value: unknown): string | number | undefined {
  return typeof value === "string" || typeof value === "number" ? value : undefined;
}
function assistantFailure(message: JsonMap): AssistantFailure | undefined {
  const error = object(message.error);
  const errorMessage = typeof message.errorMessage === "string" ? message.errorMessage.trim()
    : typeof error?.message === "string" ? error.message.trim() : "";
  if (message.stopReason !== "error" && !errorMessage) return undefined;
  const stack = [message.errorStack, message.stack, error?.stack].find((value) => typeof value === "string" && value.trim()) as string | undefined;
  const status = scalar(message.errorStatus ?? error?.status);
  const id = scalar(message.errorId ?? error?.id);
  return {
    message: errorMessage || "OMP agent failed without an error message",
    ...(stack ? { stack: stack.trim() } : {}),
    ...(status !== undefined ? { status } : {}),
    ...(id !== undefined ? { id } : {}),
  };
}

function appendLatestTurnOutcome(payload: unknown, previous: AssistantOutcome): AssistantOutcome {
  const root = object(payload); const messages = Array.isArray(root?.messages) ? root.messages : [];
  let outcome = previous;
  for (const item of messages) {
    const row = object(item); const message = object(row?.message ?? row);
    if (message?.role === "user") { outcome = {}; continue; }
    if (message?.role !== "assistant") continue;
    const failure = assistantFailure(message);
    if (failure) { outcome = { error: failure }; continue; }
    const part = contentText(message.content).join("\n").trim();
    if (part) outcome = { text: outcome.text ? `${outcome.text}\n\n${part}` : part };
  }
  return outcome;
}

export function latestAssistantText(payload: unknown): string | undefined {
  const root = object(payload); const messages = Array.isArray(root?.messages) ? root.messages : [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const row = object(messages[index]); const message = object(row?.message ?? row);
    if (message?.role !== "assistant") continue;
    const text = contentText(message.content).join("\n").trim();
    if (text) return text;
  }
  return undefined;
}

export async function latestAssistantOutcomeAcrossPages(
  getPage: (cursor?: string) => Promise<unknown>,
): Promise<AssistantOutcome> {
  let cursor: string | undefined;
  let outcome: AssistantOutcome = {};
  const visited = new Set<string>();
  let fetchNext = true;
  while (fetchNext) {
    const page = await getPage(cursor);
    outcome = appendLatestTurnOutcome(page, outcome);
    const nextCursor = object(page)?.nextCursor;
    if (typeof nextCursor === "string" && nextCursor && !visited.has(nextCursor)) {
      visited.add(nextCursor);
      cursor = nextCursor;
    } else {
      fetchNext = false;
    }
  }
  return outcome;
}

export async function latestAssistantTextAcrossPages(
  getPage: (cursor?: string) => Promise<unknown>,
): Promise<string | undefined> {
  return (await latestAssistantOutcomeAcrossPages(getPage)).text;
}
