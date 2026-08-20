export interface CodexAttachment { path: string; caption?: string; mimeType?: string }
export interface CodexResult { threadId: string; text: string; attachments: CodexAttachment[] }
export function parseCodexJsonl(output: string): CodexResult {
  let threadId = ""; let message = "";
  for (const line of output.split(/\r?\n/).filter(Boolean)) {
    const event = JSON.parse(line) as Record<string, unknown>;
    if (event.type === "thread.started" && typeof event.thread_id === "string") threadId = event.thread_id;
    const item = event.item as Record<string, unknown> | undefined;
    if (event.type === "item.completed" && item?.type === "agent_message" && typeof item.text === "string") message = item.text;
  }
  if (!threadId) throw new Error("Codex did not return a thread id");
  try {
    const parsed = JSON.parse(message) as Record<string, unknown>;
    const attachments = Array.isArray(parsed.attachments) ? parsed.attachments.map(normalizeAttachment).filter(defined) : [];
    return { threadId, text: typeof parsed.text === "string" ? parsed.text : message, attachments };
  } catch { return { threadId, text: message, attachments: [] }; }
}
function normalizeAttachment(value: unknown): CodexAttachment | undefined {
  if (!value || typeof value !== "object" || !("path" in value) || typeof value.path !== "string") return undefined;
  const row = value as Record<string, unknown>;
  return { path: value.path, ...(typeof row.caption === "string" ? { caption: row.caption } : {}),
    ...(typeof row.mimeType === "string" ? { mimeType: row.mimeType } : {}) };
}
function defined<T>(value: T | undefined): value is T { return value !== undefined; }
