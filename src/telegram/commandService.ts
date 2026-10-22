import type { AppConfig } from "../config/schema.js";
import type { ProjectRecord, ProjectRepository } from "../persistence/projects.js";
import type { SessionRepository, TopicSessionRecord } from "../persistence/sessions.js";
import type { ProjectService } from "../application/projectService.js";
import type { SessionController } from "../application/sessionController.js";
import { resolveAllowedExistingDirectory } from "../security/pathPolicy.js";
import { card, code, escapeHtml, type UiCard } from "./ui.js";
import { projectCreatedCard, projectsCard } from "./projectCards.js";
import type { TopicVisualStatus } from "./topicStatus.js";
import { ProjectSearchRegistry } from "./projectSearchRegistry.js";

export type CommandReply = UiCard;
export interface TopicFactory {
  create(title: string, status?: TopicVisualStatus): Promise<number>;
  controls(threadId: number): Promise<void>;
  close(threadId: number): Promise<void>;
  delete(threadId: number): Promise<void>;
  status(threadId: number, status: TopicVisualStatus): Promise<void>;
}

export class SessionStartupError extends Error {
  constructor(readonly logicalSessionId: string, message: string) { super(message); this.name = "SessionStartupError"; }
}
async function rollbackPrepared(topics: TopicFactory, sessions: SessionRepository,
  threadId: number, rowId: string, error: unknown): Promise<never> {
  try {
    await topics.delete(threadId);
    if (!sessions.delete(rowId)) throw new Error("Prepared session row could not be removed");
  } catch (rollbackError) {
    const primary = error instanceof Error ? error : new Error(String(error));
    const cleanup = rollbackError instanceof Error ? rollbackError : new Error(String(rollbackError));
    throw new AggregateError([primary, cleanup],
      `${primary.message}; topic/session rollback failed: ${cleanup.message}`, { cause: primary });
  }
  throw error;
}


export class CommandService {
  private readonly searchRegistry = new ProjectSearchRegistry();
  constructor(private readonly config: AppConfig, private readonly projects: ProjectRepository,
    private readonly projectService: ProjectService, private readonly sessions: SessionRepository,
    private readonly controller: SessionController, private readonly topics: TopicFactory) {}
  help(): CommandReply { return card("Agent Telegram Control", [
    "Откройте кнопочное меню командой /menu.",
    "После этого проекты, управление темой, экспорт, диагностика и операции daemon доступны без slash-команд.",
  ]); }
  projectsList(page = 0, query = "", selectGeneral = false, queryId?: string): CommandReply {
    const pageSize = 10;
    const normalized = query.trim();
    const id = normalized ? (queryId ?? this.searchRegistry.save(normalized)) : undefined;
    const rows = normalized ? this.projects.search(normalized, pageSize, page * pageSize)
      : this.projects.list(pageSize, page * pageSize);
    const total = this.projects.count(normalized);
    return projectsCard(rows, { page, total, query: normalized, queryId: id, selectGeneral, pageSize });
  }
  resolveSearchQuery(queryId: string): string | undefined { return this.searchRegistry.get(queryId); }
  async create(path: string): Promise<CommandReply> { return projectCreatedCard(await this.projectService.create(path, true), "Проект создан"); }
  async open(path: string): Promise<CommandReply> {
    const result = await this.projectService.register(path, true);
    return projectCreatedCard(result.project, result.alreadyRegistered ? "Проект уже подключён" : "Проект подключён");
  }
  async clone(url: string, path: string): Promise<CommandReply> { return projectCreatedCard(await this.projectService.clone(url, path, true), "Проект клонирован"); }
  async newChat(projectId: string, title: string): Promise<CommandReply> {
    const { project, row } = await this.createChat(projectId, title);
    return card("OMP-чат создан", [`Проект: <b>${escapeHtml(project.displayName)}</b>`, `Тема: <b>${escapeHtml(title)}</b>`,
      `Статус: запущен`, `ID сессии: ${code(row.id)}`]);
  }
  async createChat(projectId: string, title: string,
    onPrepared?: (row: TopicSessionRecord) => Promise<void>, initialStatus: TopicVisualStatus = "empty"):
    Promise<{ project: ProjectRecord; row: TopicSessionRecord }> {
    const project = this.resolveProject(projectId);
    if (!project || project.archivedAt != null) throw new Error("Проект не найден. Откройте /menu и выберите проект кнопкой.");
    let cwd: string;
    try { cwd = await resolveAllowedExistingDirectory(project.canonicalPath, this.config.workspaceRoots); }
    catch (error) {
      throw new Error(`Каталог проекта недоступен: ${error instanceof Error ? error.message : String(error)}`);
    }
    const threadId = await this.topics.create(title, initialStatus); const now = Date.now();
    const row: TopicSessionRecord = { id: `${this.config.telegramChatId}:${threadId}`, chatId: String(this.config.telegramChatId), threadId,
      channelKind: "topic", projectId: project.id, sessionId: null, sessionFile: null, title, state: "new", provider: null,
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
    try { await onPrepared?.(row); }
    catch (error) { await rollbackPrepared(this.topics, this.sessions, threadId, row.id, error); }
    try {
      await this.controller.start(row, { cwd, thinking: row.thinking, maxTimeMs: row.maxTime,
        ...(row.agentRole ? { agentRole: row.agentRole } : {}),
        ...(row.provider ? { provider: row.provider } : {}), ...(row.model ? { model: row.model } : {}),
        ...(this.config.ompProfile ? { profile: this.config.ompProfile } : {}) });
    } catch (error) {
      await this.topics.status(threadId, "failed").catch(() => undefined);
      throw new SessionStartupError(row.id,
        `Тема создана, но OMP не запустился: ${error instanceof Error ? error.message : String(error)}.`);
    }
    return { project, row };
  }
  async retry(sessionId: string): Promise<CommandReply> {
    const row = this.sessions.find(sessionId);
    if (!row || row.channelKind !== "topic" || row.threadId === null) throw new Error("Тема не найдена");
    if (row.state !== "failed" && row.state !== "new") throw new Error("Повторный запуск доступен только после ошибки запуска");
    const project = this.resolveProject(row.projectId);
    if (!project) throw new Error("Проект не найден");
    const cwd = await resolveAllowedExistingDirectory(project.canonicalPath, this.config.workspaceRoots);
    const options = { cwd, thinking: row.thinking, maxTimeMs: row.maxTime,
      ...(row.agentRole ? { agentRole: row.agentRole } : {}),
      ...(row.provider ? { provider: row.provider } : {}), ...(row.model ? { model: row.model } : {}),
      ...(this.config.ompProfile ? { profile: this.config.ompProfile } : {}) };
    const state = row.sessionFile
      ? await this.controller.resumeExisting(row, { ...options, resumeFile: row.sessionFile })
      : await this.controller.start(row, options);
    const modelText = row.model
      ? (row.provider ? `${escapeHtml(row.provider)} / ${escapeHtml(row.model)}` : escapeHtml(row.model))
      : "по умолчанию";
    return card("OMP запущен", [`Тема: <b>${escapeHtml(row.title)}</b>`,
      state.sessionId ? `Сессия: ${code(state.sessionId.slice(0, 12))}` : "Контекст будет создан при первом запросе.",
      `Модель: <b>${modelText}</b>`, `Thinking: <b>${escapeHtml(row.thinking)}</b>`,
      `Роль: <b>${escapeHtml(row.agentRole ?? "default")}</b>`,
      `Время: <b>${Math.round(row.maxTime / 1000)} сек.</b>`]);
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
