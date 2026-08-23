import { readFile } from "node:fs/promises";
import type { MirrorAttachment, MirrorEvent, MirrorMessage } from "./sessionMirrorTypes.js";

interface Entry { id?: unknown; type?: unknown; timestamp?: unknown; message?: unknown; [key: string]: unknown }
const EVENT_TYPES = new Set([
  "tool", "tool_call", "tool_result", "tool_execution_start", "tool_execution_end", "error",
  "compaction", "branch_summary", "model_change", "thinking_level_change", "terminal", "agent_end", "prompt_result",
]);

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
function text(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value.map((part) => typeof part === "string" ? part : object(part)?.text).filter((part): part is string => typeof part === "string").join("\n");
}
function attachments(value: unknown): MirrorAttachment[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const result = value.flatMap((item): MirrorAttachment[] => {
    const attachment = object(item); if (!attachment) return [];
    const safe: MirrorAttachment = {};
    if (typeof attachment.kind === "string") safe.kind = attachment.kind;
    if (typeof attachment.mime === "string") safe.mime = attachment.mime;
    if (typeof attachment.name === "string") safe.name = attachment.name;
    if (typeof attachment.size === "number") safe.size = attachment.size;
    return Object.keys(safe).length ? [safe] : [];
  });
  return result.length ? result : undefined;
}
function message(entry: Entry): MirrorMessage | undefined {
  if (entry.type !== "message" || typeof entry.id !== "string") return undefined;
  const value = object(entry.message); if (!value || typeof value.role !== "string") return undefined;
  const result: MirrorMessage = { id: entry.id, role: value.role, text: text(value.content) };
  const timestamp = value.timestamp ?? entry.timestamp;
  if (typeof timestamp === "string" || typeof timestamp === "number") result.timestamp = timestamp;
  const safeAttachments = attachments(value.attachments ?? value.images);
  if (safeAttachments) result.attachments = safeAttachments;
  return result;
}
function event(entry: Entry): MirrorEvent | undefined {
  if (typeof entry.id !== "string" || typeof entry.type !== "string" || !EVENT_TYPES.has(entry.type)) return undefined;
  const data = Object.fromEntries(Object.entries(entry).filter(([key]) => !["id", "type", "timestamp", "message", "content", "text"].includes(key)));
  const result: MirrorEvent = { id: entry.id, type: entry.type, data };
  if (typeof entry.timestamp === "string" || typeof entry.timestamp === "number") result.timestamp = entry.timestamp;
  return result;
}
export async function parseMirrorEntries(path: string): Promise<{ messages: MirrorMessage[]; events: MirrorEvent[] }> {
  let source: string;
  try { source = await readFile(path, "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return { messages: [], events: [] }; throw error; }
  const messages = new Map<string, MirrorMessage>(); const events = new Map<string, MirrorEvent>();
  for (const line of source.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let entry: Entry; try { entry = JSON.parse(line) as Entry; } catch { continue; }
    const normalizedMessage = message(entry); if (normalizedMessage) messages.set(normalizedMessage.id, normalizedMessage);
    const normalizedEvent = event(entry); if (normalizedEvent) events.set(normalizedEvent.id, normalizedEvent);
  }
  return { messages: [...messages.values()], events: [...events.values()] };
}
