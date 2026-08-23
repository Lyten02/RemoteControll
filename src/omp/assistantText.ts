type JsonMap = Record<string, unknown>;
function object(value: unknown): JsonMap | undefined { return value && typeof value === "object" ? value as JsonMap : undefined; }
function contentText(content: unknown): string[] {
  if (!Array.isArray(content)) return [];
  return content.flatMap((item) => { const part = object(item); return part?.type === "text" && typeof part.text === "string" ? [part.text] : []; });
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

function appendLatestTurnText(payload: unknown, previous: string | undefined): string | undefined {
  const root = object(payload); const messages = Array.isArray(root?.messages) ? root.messages : [];
  let text = previous;
  for (const item of messages) {
    const row = object(item); const message = object(row?.message ?? row);
    if (message?.role === "user") { text = undefined; continue; }
    if (message?.role !== "assistant") continue;
    const part = contentText(message.content).join("\n").trim();
    if (part) text = text ? `${text}\n\n${part}` : part;
  }
  return text;
}

export async function latestAssistantTextAcrossPages(
  getPage: (cursor?: string) => Promise<unknown>,
): Promise<string | undefined> {
  let cursor: string | undefined;
  let latest: string | undefined;
  const visited = new Set<string>();
  let fetchNext = true;
  while (fetchNext) {
    const page = await getPage(cursor);
    latest = appendLatestTurnText(page, latest);
    const nextCursor = object(page)?.nextCursor;
    if (typeof nextCursor === "string" && nextCursor && !visited.has(nextCursor)) {
      visited.add(nextCursor);
      cursor = nextCursor;
    } else {
      fetchNext = false;
    }
  }
  return latest;
}
