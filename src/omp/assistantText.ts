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
