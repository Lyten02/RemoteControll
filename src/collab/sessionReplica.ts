import { readFile } from "node:fs/promises";

const REPLICATED_ENTRY_TYPES = new Set([
  "message", "custom_message", "compaction", "branch_summary", "model_change", "thinking_level_change",
]);

interface JsonObject { type?: unknown; id?: unknown; [key: string]: unknown }
export interface SessionSnapshot { header: JsonObject; entries: JsonObject[] }
export interface SessionSnapshotFallback { sessionId: string; cwd: string; title: string }

function object(value: unknown): JsonObject | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : undefined;
}

export async function readSessionSnapshot(path: string, fallback?: SessionSnapshotFallback): Promise<SessionSnapshot> {
  let text: string;
  try { text = await readFile(path, "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" || !fallback) throw error;
    return { header: { type: "session", version: 3, id: fallback.sessionId, timestamp: new Date().toISOString(),
      cwd: fallback.cwd, title: fallback.title }, entries: [] };
  }
  let header: JsonObject | undefined; const entries: JsonObject[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let parsed: JsonObject | undefined;
    try { parsed = object(JSON.parse(line)); } catch { continue; }
    if (!parsed) continue;
    if (parsed.type === "session" && !header) header = parsed;
    else if (typeof parsed.type === "string" && REPLICATED_ENTRY_TYPES.has(parsed.type) && typeof parsed.id === "string") entries.push(parsed);
  }
  if (!header) throw new Error("Текущая OMP-сессия не содержит корректный заголовок");
  return { header, entries };
}

export function unseenEntries(snapshot: SessionSnapshot, seen: Set<string>): JsonObject[] {
  const fresh: JsonObject[] = [];
  for (const entry of snapshot.entries) {
    const id = entry.id as string; if (seen.has(id)) continue;
    seen.add(id); fresh.push(entry);
  }
  return fresh;
}
