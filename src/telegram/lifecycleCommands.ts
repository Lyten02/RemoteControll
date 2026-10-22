import type { AppConfig } from "../config/schema.js";
import type { ProjectRepository } from "../persistence/projects.js";
import type { SessionRepository, TopicSessionRecord } from "../persistence/sessions.js";
import type { SessionController } from "../application/sessionController.js";
import type { TopicFactory } from "./commandService.js";
import type { OmpStartOptions } from "../omp/port.js";
import type { SessionMirrorService } from "../application/sessionMirrorService.js";
import { resolveAllowedExistingDirectory } from "../security/pathPolicy.js";

export class LifecycleCommands {
  private readonly clearing = new Set<string>();
  constructor(private readonly config: AppConfig, private readonly projects: ProjectRepository,
    private readonly sessions: SessionRepository, private readonly controller: SessionController,
    private readonly topics: Pick<TopicFactory, "create" | "controls" | "close" | "delete">,
    private readonly mirror?: SessionMirrorService) {}
  async resume(chatId: bigint, threadId?: number): Promise<string> {
    const row = this.current(chatId, threadId); if (!row.sessionFile) throw new Error("Нет сохранённой OMP-сессии");
    const project = this.projects.find(row.projectId); if (!project) throw new Error("Проект не найден");
    const cwd = await resolveAllowedExistingDirectory(project.canonicalPath, this.config.workspaceRoots);
    await this.controller.resumeExisting(row, { cwd, resumeFile: row.sessionFile,
      thinking: row.thinking, maxTimeMs: row.maxTime, ...(row.agentRole ? { agentRole: row.agentRole } : {}),
      ...(row.provider ? { provider: row.provider } : {}), ...(row.model ? { model: row.model } : {}),
      ...(this.config.ompProfile ? { profile: this.config.ompProfile } : {}) });
    return "OMP-сессия возобновлена.";
  }
  async reset(chatId: bigint, threadId?: number): Promise<string> {
    const row = this.current(chatId, threadId);
    if (this.controller.isActive(row.id)) {
      const state = await this.controller.reset(row.id);
      return state.sessionId ? `Новый контекст создан: ${state.sessionId.slice(0, 12)}` :
        "Новый контекст будет создан при первом запросе.";
    }
    const project = this.projects.find(row.projectId); if (!project) throw new Error("Проект не найден");
    const cwd = await resolveAllowedExistingDirectory(project.canonicalPath, this.config.workspaceRoots);
    const state = await this.controller.start(row, { cwd, thinking: row.thinking,
      maxTimeMs: row.maxTime, ...(row.agentRole ? { agentRole: row.agentRole } : {}),
      ...(row.provider ? { provider: row.provider } : {}), ...(row.model ? { model: row.model } : {}),
      ...(this.config.ompProfile ? { profile: this.config.ompProfile } : {}) });
    return state.sessionId ? `OMP запущен с новым контекстом: ${state.sessionId.slice(0, 12)}` :
      "OMP готов; новый контекст будет создан при первом запросе.";
  }
  async clear(chatId: bigint, threadId?: number): Promise<{ threadId: number; sessionId: string | null }> {
    const old = this.current(chatId, threadId);
    if (this.clearing.has(old.id)) throw new Error("Очистка этой темы уже выполняется");
    this.clearing.add(old.id);
    try {
      const project = this.projects.find(old.projectId); if (!project) throw new Error("Проект не найден");
      const cwd = await resolveAllowedExistingDirectory(project.canonicalPath, this.config.workspaceRoots);
      const newThreadId = await this.topics.create(old.title); const now = Date.now();
      const fresh = { ...old, id: `${chatId}:${newThreadId}`, threadId: newThreadId, sessionId: null,
        sessionFile: null, state: "new" as const, childPid: null, createdAt: now, lastActivity: now, lastError: null };
      let freshCreated = false;
      let state: Awaited<ReturnType<SessionController["start"]>>;
      try {
        this.sessions.create(fresh); freshCreated = true;
        await this.topics.controls(newThreadId);
        state = await this.controller.start(fresh, this.startOptions(old, cwd));
      } catch (error) {
        await this.controller.stop(fresh.id).catch(() => undefined);
        await this.topics.delete(newThreadId).catch(() => undefined);
        if (freshCreated) {
          try {
            this.sessions.updateState(fresh.id, "archived", null, error instanceof Error ? error.message : String(error));
          } catch { /* Preserve the replacement error when persistence cleanup fails. */ }
        }
        throw error;
      }
      await this.controller.stop(old.id);
      await this.topics.delete(old.threadId);
      this.sessions.updateState(old.id, "archived", null);
      await this.mirror?.sync(old.id);
      return { threadId: newThreadId, sessionId: state.sessionId };
    } finally {
      this.clearing.delete(old.id);
    }
  }
  async stop(chatId: bigint, threadId?: number): Promise<void> {
    const row = this.current(chatId, threadId);
    await this.controller.stop(row.id); await this.topics.delete(row.threadId);
    this.sessions.updateState(row.id, "archived", null);
    await this.mirror?.sync(row.id);
  }
  async stopSession(sessionId: string): Promise<boolean> {
    const row = this.sessions.find(sessionId);
    if (!row || row.state === "archived" || row.threadId === null) return false;
    await this.controller.stop(row.id);
    await this.topics.delete(row.threadId);
    this.sessions.updateState(row.id, "archived", null);
    await this.mirror?.sync(row.id);
    return true;
  }
  async stopAll(chatId: bigint): Promise<{ deleted: number; failed: number }> {
    const rows = this.sessions.listChat(String(chatId)); let deleted = 0; let failed = 0;
    for (const row of rows) {
      try {
        if (row.threadId === null) continue;
        await this.controller.stop(row.id); await this.topics.delete(row.threadId);
        this.sessions.updateState(row.id, "archived", null);
        deleted += 1;
        await this.mirror?.sync(row.id);
      } catch { failed += 1; }
    }
    return { deleted, failed };
  }
  async archive(chatId: bigint, threadId?: number): Promise<void> {
    const row = this.current(chatId, threadId);
    await this.controller.stop(row.id); await this.topics.close(row.threadId);
    this.sessions.updateState(row.id, "archived", null);
    await this.mirror?.sync(row.id);
  }
  private startOptions(row: ReturnType<LifecycleCommands["current"]>, cwd: string): OmpStartOptions {
    return { cwd, thinking: row.thinking, maxTimeMs: row.maxTime,
      ...(row.agentRole ? { agentRole: row.agentRole } : {}),
      ...(row.provider ? { provider: row.provider } : {}), ...(row.model ? { model: row.model } : {}),
      ...(this.config.ompProfile ? { profile: this.config.ompProfile } : {}) };
  }
  private current(chatId: bigint, threadId?: number): TopicSessionRecord & { threadId: number } {
    if (!threadId) throw new Error("Команда доступна только внутри темы");
    const row = this.sessions.byTopic(String(chatId), threadId);
    if (!row || row.threadId === null) throw new Error("Тема не привязана к OMP-сессии");
    return row as TopicSessionRecord & { threadId: number };
  }
}
