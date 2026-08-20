import type { AppConfig } from "../config/schema.js";
import type { ProjectRepository } from "../persistence/projects.js";
import type { SessionRepository, TopicSessionRecord } from "../persistence/sessions.js";
import type { ProjectService } from "../application/projectService.js";
import type { SessionController } from "../application/sessionController.js";
import { card, code, type UiCard } from "./ui.js";
import { projectCreatedCard, projectsCard } from "./projectCards.js";

export type CommandReply = UiCard;
export interface TopicFactory { create(title: string): Promise<number>; close(threadId: number): Promise<void>; delete(threadId: number): Promise<void> }

export class CommandService {
  constructor(private readonly config: AppConfig, private readonly projects: ProjectRepository,
    private readonly projectService: ProjectService, private readonly sessions: SessionRepository,
    private readonly controller: SessionController, private readonly topics: TopicFactory) {}
  help(): CommandReply { return card("OMP Telegram Control", [
    "<b>Проекты</b>", `${code("/projects")} — список и быстрые действия`, `${code("/open <путь>")} — подключить существующую папку`,
    `${code("/create <путь>")} — создать новую папку`, `${code("/clone <URL> <путь>")} — клонировать Git`,
    "", "<b>Чаты и текущая тема</b>", `${code("/newchat")} — выбрать проект и создать тему`, `${code("/resume")} · ${code("/reset")} · ${code("/clear")} · ${code("/stop")} · ${code("/stop_all")} · ${code("/archive")} · ${code("/export")} · ${code("/share")}`,
    "", "<b>Информация</b>", `${code("/models")} · ${code("/usage")} · ${code("/stats")} · ${code("/status")} · ${code("/doctor")}`,
  ]); }
  projectsList(): CommandReply { return projectsCard(this.projects.list(20, 0)); }
  async create(path: string): Promise<CommandReply> { return projectCreatedCard(await this.projectService.create(path, true), "Проект создан"); }
  async open(path: string): Promise<CommandReply> { return projectCreatedCard(await this.projectService.register(path, true), "Проект подключён"); }
  async clone(url: string, path: string): Promise<CommandReply> { return projectCreatedCard(await this.projectService.clone(url, path, true), "Проект клонирован"); }
  async newChat(projectId: string, title: string): Promise<CommandReply> {
    const project = this.resolveProject(projectId); if (!project) throw new Error("Проект не найден. Откройте /projects и выберите проект кнопкой.");
    const threadId = await this.topics.create(title); const now = Date.now();
    const row: TopicSessionRecord = { id: `${this.config.telegramChatId}:${threadId}`, chatId: String(this.config.telegramChatId), threadId,
      projectId, sessionId: null, sessionFile: null, title, state: "new", backend: null,
      model: this.config.defaultModel ?? null,
      thinking: this.config.defaultThinking, maxTime: this.config.defaultMaxTime,
      childPid: null, lastActivity: now, lastError: null };
    this.sessions.create(row);
    try {
      await this.controller.start(row, { cwd: project.canonicalPath, thinking: row.thinking,
        maxTimeMs: row.maxTime, ...(row.model ? { model: row.model } : {}), ...(this.config.ompProfile ? { profile: this.config.ompProfile } : {}) });
    } catch (error) {
      throw new Error(`Тема создана, но OMP не запустился: ${error instanceof Error ? error.message : String(error)}. Откройте тему и повторите /reset после исправления.`);
    }
    return card("OMP-чат создан", [`Проект: <b>${project.displayName}</b>`, `Тема: <b>${title}</b>`, `Статус: запущен`, `ID сессии: ${code(row.id)}`]);
  }
  project(id: string) { return this.resolveProject(id); }
  private resolveProject(query: string) {
    const normalized = query.toLocaleLowerCase();
    return this.projects.find(query) ?? this.projects.list(1000, 0).find((project) =>
      project.id.startsWith(query) || project.displayName.toLocaleLowerCase() === normalized);
  }
  current(chatId: bigint, threadId?: number): TopicSessionRecord {
    if (!threadId) throw new Error("Команда доступна только внутри темы");
    const row = this.sessions.byTopic(String(chatId), threadId); if (!row) throw new Error("Тема не привязана к OMP-сессии"); return row;
  }
}
