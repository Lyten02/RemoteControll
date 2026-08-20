import type { AppConfig } from "../config/schema.js";
import type { ProjectRepository } from "../persistence/projects.js";
import type { SessionRepository } from "../persistence/sessions.js";
import type { SessionController } from "../application/sessionController.js";
import type { TopicFactory } from "./commandService.js";
import type { OmpStartOptions } from "../omp/port.js";

export class LifecycleCommands {
  constructor(private readonly config: AppConfig, private readonly projects: ProjectRepository,
    private readonly sessions: SessionRepository, private readonly controller: SessionController,
    private readonly topics: Pick<TopicFactory, "create" | "delete">) {}
  async resume(chatId: bigint, threadId?: number): Promise<string> {
    const row = this.current(chatId, threadId); if (!row.sessionFile) throw new Error("Нет сохранённой OMP-сессии");
    const project = this.projects.find(row.projectId); if (!project) throw new Error("Проект не найден");
    if (this.config.agentBackend === "codex" && !row.sessionFile.startsWith("codex:")) {
      await this.controller.start(row, { cwd: project.canonicalPath, thinking: row.thinking,
        maxTimeMs: row.maxTime, ...(row.model ? { model: row.model } : {}) });
    } else await this.controller.resumeExisting(row, { cwd: project.canonicalPath, resumeFile: row.sessionFile,
      thinking: row.thinking, maxTimeMs: row.maxTime, ...(row.model ? { model: row.model } : {}),
      ...(this.config.ompProfile ? { profile: this.config.ompProfile } : {}) });
    return "OMP-сессия возобновлена.";
  }
  async reset(chatId: bigint, threadId?: number): Promise<string> {
    const row = this.current(chatId, threadId);
    if (this.controller.isActive(row.id)) {
      const state = await this.controller.reset(row.id);
      return `Новый контекст создан: ${state.sessionId.slice(0, 12)}`;
    }
    const project = this.projects.find(row.projectId); if (!project) throw new Error("Проект не найден");
    const state = await this.controller.start(row, { cwd: project.canonicalPath, thinking: row.thinking,
      maxTimeMs: row.maxTime, ...(row.model ? { model: row.model } : {}),
      ...(this.config.ompProfile ? { profile: this.config.ompProfile } : {}) });
    return `OMP запущен с новым контекстом: ${state.sessionId.slice(0, 12)}`;
  }
  async clear(chatId: bigint, threadId?: number): Promise<{ threadId: number; sessionId: string }> {
    const old = this.current(chatId, threadId);
    const project = this.projects.find(old.projectId); if (!project) throw new Error("Проект не найден");
    await this.controller.stop(old.id);
    const newThreadId = await this.topics.create(old.title); const now = Date.now();
    const fresh = { ...old, id: `${chatId}:${newThreadId}`, threadId: newThreadId, sessionId: null,
      sessionFile: null, state: "new" as const, backend: null, childPid: null, lastActivity: now, lastError: null };
    this.sessions.create(fresh);
    try {
      const state = await this.controller.start(fresh, this.startOptions(old, project.canonicalPath));
      await this.topics.delete(old.threadId);
      this.sessions.updateState(old.id, "archived", null);
      return { threadId: newThreadId, sessionId: state.sessionId };
    } catch (error) {
      await this.controller.stop(fresh.id).catch(() => undefined);
      await this.topics.delete(newThreadId).catch(() => undefined);
      this.sessions.updateState(fresh.id, "archived", null, error instanceof Error ? error.message : String(error));
      throw error;
    }
  }
  async stop(chatId: bigint, threadId?: number): Promise<void> {
    const row = this.current(chatId, threadId);
    await this.controller.stop(row.id); await this.topics.delete(row.threadId);
    this.sessions.updateState(row.id, "archived", null);
  }
  async stopAll(chatId: bigint): Promise<{ deleted: number; failed: number }> {
    const rows = this.sessions.listChat(String(chatId)); let deleted = 0; let failed = 0;
    for (const row of rows) {
      try {
        await this.controller.stop(row.id); await this.topics.delete(row.threadId);
        this.sessions.updateState(row.id, "archived", null); deleted += 1;
      } catch { failed += 1; }
    }
    return { deleted, failed };
  }
  archive(chatId: bigint, threadId?: number): string {
    const row = this.current(chatId, threadId); this.sessions.updateState(row.id, "archived", null); return "Сессия архивирована.";
  }
  private startOptions(row: ReturnType<LifecycleCommands["current"]>, cwd: string): OmpStartOptions {
    return { cwd, thinking: row.thinking, maxTimeMs: row.maxTime,
      ...(row.model ? { model: row.model } : {}), ...(this.config.ompProfile ? { profile: this.config.ompProfile } : {}) };
  }
  private current(chatId: bigint, threadId?: number) {
    if (!threadId) throw new Error("Команда доступна только внутри темы");
    const row = this.sessions.byTopic(String(chatId), threadId); if (!row) throw new Error("Тема не привязана к OMP-сессии"); return row;
  }
}
