import { createReadStream } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { createInterface } from "node:readline";
import { join } from "node:path";

export interface SavedSession { id: string; file: string; title: string; preview: string; modifiedAt: number; size: number }

async function metadata(file: string): Promise<SavedSession | undefined> {
  const info = await stat(file);
  const lines = createInterface({ input: createReadStream(file, { encoding: "utf8" }), crlfDelay: Infinity });
  let id = ""; let title = "Untitled"; let preview = "";
  for await (const line of lines) {
    try {
      const value = JSON.parse(line) as Record<string, unknown>;
      const candidate = value.sessionId ?? value.session_id ?? value.id;
      if (typeof candidate === "string") id ||= candidate;
      if (typeof value.title === "string") title = value.title;
      const text = value.text ?? value.content;
      if (!preview && typeof text === "string") preview = text.slice(0, 160);
    } catch { /* ignore partial historical lines */ }
    if (id && preview) break;
  }
  return id ? { id, file, title, preview, modifiedAt: info.mtimeMs, size: info.size } : undefined;
}

export class SavedSessionIndex {
  async list(directory: string, cursor = 0, limit = 10): Promise<{ items: SavedSession[]; next?: number }> {
    const files = (await readdir(directory, { withFileTypes: true })).filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl"));
    const records = (await Promise.all(files.map((entry) => metadata(join(directory, entry.name)))))
      .filter((value): value is SavedSession => Boolean(value)).sort((a, b) => b.modifiedAt - a.modifiedAt);
    const items = records.slice(cursor, cursor + limit);
    const next = cursor + limit < records.length ? cursor + limit : undefined;
    return next === undefined ? { items } : { items, next };
  }
}
