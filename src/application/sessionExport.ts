import { execFile } from "node:child_process";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { promisify } from "node:util";
import type { AppConfig } from "../config/schema.js";
import type { TopicSessionRecord } from "../persistence/sessions.js";

const exec = promisify(execFile);
export type ExportFormat = "html" | "json" | "markdown";
export interface ExportDocument { path: string; filename: string; format: ExportFormat }
type CommandRunner = (executable: string, args: string[], cwd: string) => Promise<string>;

interface TranscriptMessage { role: string; text: string }
interface Transcript { sessionId: string; exportedAt: string; messages: TranscriptMessage[]; events: unknown[] }

const runCommand: CommandRunner = async (executable, args, cwd) => {
  const result = await exec(executable, args, {
    cwd, windowsHide: true, timeout: 30_000, maxBuffer: 2 * 1024 * 1024,
  });
  return result.stdout.trim();
};

function textContent(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value.map((item) => {
    if (!item || typeof item !== "object") return "";
    const part = item as Record<string, unknown>;
    return typeof part.text === "string" ? part.text : typeof part.content === "string" ? part.content : "";
  }).filter(Boolean).join("\n");
}

function transcript(events: unknown[], sessionId: string): Transcript {
  const messages: TranscriptMessage[] = [];
  for (const event of events) {
    if (!event || typeof event !== "object") continue;
    const record = event as Record<string, unknown>;
    const payload = record.payload && typeof record.payload === "object"
      ? record.payload as Record<string, unknown> : record;
    const message = payload.message && typeof payload.message === "object"
      ? payload.message as Record<string, unknown> : payload;
    if (message.type !== "message" && record.type !== "message") continue;
    const role = typeof message.role === "string" ? message.role : "unknown";
    const text = textContent(message.content);
    if (text) messages.push({ role, text });
  }
  return { sessionId, exportedAt: new Date().toISOString(), messages, events };
}

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

function render(value: Transcript, format: ExportFormat): string {
  if (format === "json") return `${JSON.stringify(value, null, 2)}\n`;
  if (format === "markdown") return [`# OMP session ${value.sessionId}`, "",
    ...value.messages.flatMap((message) => [`## ${message.role}`, "", message.text, ""])].join("\n");
  const body = value.messages.map((message) => `<section><h2>${escapeHtml(message.role)}</h2><pre>${escapeHtml(message.text)}</pre></section>`).join("\n");
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(value.sessionId)}</title>` +
    `<style>body{font:16px system-ui;max-width:900px;margin:auto;padding:24px}pre{white-space:pre-wrap}</style></head>` +
    `<body><h1>OMP session ${escapeHtml(value.sessionId)}</h1>${body}</body></html>\n`;
}

async function jsonLines(path: string): Promise<unknown[]> {
  const content = await readFile(path, "utf8"); const values: unknown[] = [];
  for (const line of content.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try { values.push(JSON.parse(line) as unknown); } catch { values.push({ type: "unparsed", text: line }); }
  }
  return values;
}


export class SessionExporter {
  constructor(private readonly config: AppConfig, private readonly command: CommandRunner = runCommand) {}
  async export(row: TopicSessionRecord, format: ExportFormat): Promise<ExportDocument> {
    if (!row.sessionFile || !row.sessionId) throw new Error("Нет сохранённой сессии для экспорта");
    if (format === "html") {
      const directory = join(this.config.dataDir, "exports");
      await mkdir(directory, { recursive: true });
      const output = await this.command(this.config.ompExecutable, ["--export", row.sessionFile], directory);
      const exported = /^Exported to:\s*(.+?)\s*$/m.exec(output)?.[1];
      if (!exported) throw new Error("OMP завершил экспорт, но не сообщил путь к HTML-файлу");
      const path = resolve(directory, exported);
      const details = await stat(path).catch(() => undefined);
      if (!details?.isFile()) throw new Error(`OMP не создал экспортированный HTML-файл: ${path}`);
      return { path, filename: basename(path), format };
    }
    const value = transcript(await jsonLines(row.sessionFile), row.sessionId);
    const directory = join(this.config.dataDir, "exports"); await mkdir(directory, { recursive: true });
    const extension = format === "markdown" ? "md" : format;
    const filename = `omp-${row.sessionId.replaceAll(/[^a-zA-Z0-9_-]/g, "-")}.${extension}`;
    const path = join(directory, filename); await writeFile(path, render(value, format), "utf8");
    return { path, filename, format };
  }
}
