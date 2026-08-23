import { createHash } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { atomicWriteFile } from "./atomicFile.js";
import { parseMirrorEntries } from "./sessionMirrorParser.js";
import { SESSION_MIRROR_VERSION, type MirrorMetadata, type MirrorSource } from "./sessionMirrorTypes.js";

interface MirrorIndexEntry { logicalSessionId: string; directory: string; metadata: string }
interface MirrorIndex { formatVersion: number; updatedAt: number; sessions: MirrorIndexEntry[] }

export function safeMirrorDirectory(id: string): string {
  const slug = id.normalize("NFKC").replaceAll(/[^a-zA-Z0-9_-]+/g, "-").replaceAll(/^-+|-+$/g, "").slice(0, 48) || "session";
  return `${slug}-${createHash("sha256").update(id).digest("hex").slice(0, 16)}`;
}
function jsonLines(values: unknown[]): string {
  return values.length ? `${values.map((value) => JSON.stringify(value)).join("\n")}\n` : "";
}

export class SessionMirror {
  readonly root: string;
  private pending = Promise.resolve();
  constructor(root: string) { this.root = resolve(root); }
  sync(source: MirrorSource): Promise<void> {
    const work = this.pending.catch(() => undefined).then(() => this.write(source));
    this.pending = work; return work;
  }
  async backfill(sources: MirrorSource[]): Promise<void> {
    for (const source of sources) await this.sync(source);
  }
  async close(): Promise<void> { await this.pending; }
  private async write(source: MirrorSource): Promise<void> {
    await mkdir(this.root, { recursive: true });
    const directoryName = safeMirrorDirectory(source.logicalSessionId);
    const directory = resolve(this.root, directoryName);
    if (!directory.startsWith(`${this.root}${process.platform === "win32" ? "\\" : "/"}`)) throw new Error("Unsafe session mirror directory");
    await mkdir(directory, { recursive: true });
    const parsed = source.ompSessionFile ? await parseMirrorEntries(source.ompSessionFile) : { messages: [], events: [] };
    const metadata: MirrorMetadata = { ...source, formatVersion: SESSION_MIRROR_VERSION, lastSynced: Date.now() };
    await atomicWriteFile(join(directory, "metadata.json"), `${JSON.stringify(metadata, null, 2)}\n`);
    await atomicWriteFile(join(directory, "messages.jsonl"), jsonLines(parsed.messages));
    await atomicWriteFile(join(directory, "events.jsonl"), jsonLines(parsed.events));
    const index = await this.readIndex();
    index.sessions = index.sessions.filter((entry) => entry.logicalSessionId !== source.logicalSessionId);
    index.sessions.push({ logicalSessionId: source.logicalSessionId, directory: directoryName, metadata: `${directoryName}/metadata.json` });
    index.sessions.sort((left, right) => left.logicalSessionId.localeCompare(right.logicalSessionId));
    index.updatedAt = Date.now();
    await atomicWriteFile(join(this.root, "index.json"), `${JSON.stringify(index, null, 2)}\n`);
  }
  private async readIndex(): Promise<MirrorIndex> {
    try {
      const value = JSON.parse(await readFile(join(this.root, "index.json"), "utf8")) as Partial<MirrorIndex>;
      return { formatVersion: SESSION_MIRROR_VERSION, updatedAt: Number(value.updatedAt) || 0,
        sessions: Array.isArray(value.sessions) ? value.sessions.filter((entry): entry is MirrorIndexEntry =>
          Boolean(entry) && typeof entry.logicalSessionId === "string" && typeof entry.directory === "string" && typeof entry.metadata === "string") : [] };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
      return { formatVersion: SESSION_MIRROR_VERSION, updatedAt: 0, sessions: [] };
    }
  }
}
