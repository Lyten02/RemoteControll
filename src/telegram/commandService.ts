import type { AppConfig } from "../config/schema.js";
import type { ProjectRecord, ProjectRepository } from "../persistence/projects.js";
import type { SessionRepository, TopicSessionRecord } from "../persistence/sessions.js";
import type { ProjectService } from "../application/projectService.js";
import type { SessionController } from "../application/sessionController.js";
import { resolveAllowedExistingPath } from "../security/pathPolicy.js";
import { card, code, type UiCard } from "./ui.js";
import { projectCreatedCard, projectsCard } from "./projectCards.js";
import type { TopicVisualStatus } from "./topicStatus.js";

export type CommandReply = UiCard;
export interface TopicFactory {
  create(title: string, status?: TopicVisualStatus): Promise<number>;
  controls(threadId: number): Promise<void>;
  close(threadId: number): Promise<void>;
  delete(threadId: number): Promise<void>;
  status(threadId: number, status: TopicVisualStatus): Promise<void>;
}

export class CommandService {
  constructor(private readonly config: AppConfig, private readonly projects: ProjectRepository,
    private readonly projectService: ProjectService, private readonly sessions: SessionRepository,
    private readonly controller: SessionController, private readonly topics: TopicFactory) {}
  help(): CommandReply { return card("Agent Telegram Control", [
    "Откройте кнопочное меню командой /menu.",
    "После этого проекты, управление темой, экспорт, диагностика и операции daemon доступны без slash-команд.",
  ]); }
  projectsList(): CommandReply { return projectsCard(this.projects.list(20, 0)); }
  async create(path: string): Promise<CommandReply> { return projectCreatedCard(await this.projectService.create(path, true), "Проект создан"); }
  async open(path: string): Promise<CommandReply> { return projectCreatedCard(await this.projectService.register(path, true), "Проект подключён"); }
  async clone(url: string, path: string): Promise<CommandReply> { return projectCreatedCard(await this.projectService.clone(url, path, true), "Проект клонирован"); }
  async newChat(projectId: string, title: string): Promise<CommandReply> {
    const { project, row } = await this.createChat(projectId, title);
    return card("OMP-чат создан", [`Проект: <b>${project.displayName}</b>`, `Тема: <b>${title}</b>`,
      `Статус: запущен`, `ID сессии: ${code(row.id)}`]);
  }
  async createChat(projectId: string, title: string,
    onPrepared?: (row: TopicSessionRecord) => Promise<void>, initialStatus: TopicVisualStatus = "empty"):
    Promise<{ project: ProjectRecord; row: TopicSessionRecord }> {
    const project = this.resolveProject(projectId);
    if (!project || project.archivedAt != null) throw new Error("Проект не найден. Откройте /menu и выберите проект кнопкой.");
    let cwd: string;
    try { cwd = await resolveAllowedExistingPath(project.canonicalPath, this.config.workspaceRoots); }
    catch (error) {
      throw new Error(`Каталог проекта недоступен: ${error instanceof Error ? error.message : String(error)}`);
    }
    const threadId = await this.topics.create(title, initialStatus); const now = Date.now();
    const row: TopicSessionRecord = { id: `${this.config.telegramChatId}:${threadId}`, chatId: String(this.config.telegramChatId), threadId,
      projectId, sessionId: null, sessionFile: null, title, state: "new", provider: null,
      model: this.config.defaultModel ?? null, thinking: this.config.defaultThinking, agentRole: "default",
      maxTime: this.config.defaultMaxTime, childPid: null, createdAt: now, processStartedAt: null,
      processSessionIdentity: null, processExecutable: null, daemonInstanceId: null,
      lastActivity: now, lastError: null };
    this.sessions.create(row);
    try {
      await this.topics.controls(threadId);
    } catch (error) {
      throw new Error(`Тема создана, но клавиатура управления не отправлена: ${error instanceof Error ? error.message : String(error)}. Откройте тему и отправьте /menu.`);
    }
    await onPrepared?.(row);
    try {
      await this.controller.start(row, { cwd, thinking: row.thinking, maxTimeMs: row.maxTime,
        ...(row.agentRole ? { agentRole: row.agentRole } : {}),
        ...(row.provider ? { provider: row.provider } : {}), ...(row.model ? { model: row.model } : {}),
        ...(this.config.ompProfile ? { profile: this.config.ompProfile } : {}) });
    } catch (error) {
      await this.topics.status(threadId, "failed").catch(() => undefined);
      throw new Error(`Тема создана, но OMP не запустился: ${error instanceof Error ? error.message : String(error)}. Откройте тему и повторите запуск после исправления.`);
    }
    return { project, row };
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
