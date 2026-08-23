import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { AppConfig } from "../config/schema.js";
import type { ProjectRepository } from "../persistence/projects.js";
import type { SessionRepository } from "../persistence/sessions.js";
import { SessionExporter, type ExportDocument, type ExportFormat } from "../application/sessionExport.js";
import { card, code, type UiCard } from "./ui.js";
import { formatModels, formatStats, formatUsage } from "./diagnosticFormatters.js";

const run = promisify(execFile);
export type DiagnosticCommandRunner = (executable: string, args: string[]) => Promise<string>;
async function command(executable: string, args: string[]): Promise<string> {
  const result = await run(executable, args, { windowsHide: true, timeout: 30_000, maxBuffer: 2 * 1024 * 1024 });
  return result.stdout.trim();
}
export class DiagnosticCommands {
  private readonly started = Date.now();
  constructor(private readonly config: AppConfig, private readonly projects: ProjectRepository,
    private readonly sessions: SessionRepository, private readonly exporter = new SessionExporter(config),
    private readonly runCommand: DiagnosticCommandRunner = command) {}
  async status(chatId?: bigint): Promise<UiCard> {
    const version = await this.runCommand(this.config.ompExecutable, ["--version"]).catch(() => "недоступен");
    const active = this.sessions.active().filter((row) => chatId === undefined || row.chatId === String(chatId));
    const sessionLines = active.map((row) => `• ${code(row.title)} — ${code(row.state)}`);
    return card("Состояние системы", [`Бот: <b>работает</b>`, `OMP: ${code(version)}`,
      `Проектов: <b>${this.projects.list(1000, 0).length}</b>`, `Активных сессий: <b>${active.length}</b>`,
      ...sessionLines, `Время работы: <b>${Math.floor((Date.now() - this.started) / 60_000)} мин.</b>`]);
  }
  async models(): Promise<UiCard> { const raw = await this.runCommand(this.config.ompExecutable, ["models", "--json"]); return formatModels(raw); }
  async usage(): Promise<UiCard> { const raw = await this.runCommand(this.config.ompExecutable, ["usage", "--json"]); return formatUsage(raw); }
  async stats(): Promise<UiCard> { const raw = await this.runCommand(this.config.ompExecutable, ["stats", "--json"]); return formatStats(raw); }
  async update(): Promise<UiCard> {
    const raw = await this.runCommand(this.config.ompExecutable, ["update", "--check", "--json"]).catch(() => "");
    return raw ? card("Обновления OMP", [code(raw.slice(0, 1000))])
      : card("Обновления OMP", ["Автоматическая проверка недоступна.", "Установка обновлений не выполнялась."]);
  }
  async doctor(chatType: string, forumEnabled: boolean): Promise<UiCard> {
    const probe = await this.runCommand(this.config.ompExecutable, ["--version"])
      .then((output) => ({ output }), () => undefined);
    const result = probe ? "доступен" : "недоступен";
    const telegramReady = chatType === "supergroup" && forumEnabled;
    const ready = telegramReady && (result === "доступен" || result.includes("предупреждения"));
    return card("Диагностика", [`Тип чата: <b>${chatType}</b>`, `Темы: <b>${forumEnabled ? "включены" : "выключены"}</b>`,
      `OMP: <b>${result}</b>`, `Результат: <b>${ready ? "всё готово" : "нужна настройка"}</b>`]);
  }
  async export(chatId: bigint, threadId: number | undefined, format: ExportFormat = "html"): Promise<ExportDocument> {
    if (!threadId) throw new Error("Команда доступна только внутри темы");
    const row = this.sessions.byTopic(String(chatId), threadId); if (!row) throw new Error("Сессия не найдена");
    return this.exporter.export(row, format);
  }
}
