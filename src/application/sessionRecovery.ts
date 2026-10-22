import type { Api } from "grammy";
import type { AppConfig } from "../config/schema.js";
import type { ProjectRepository } from "../persistence/projects.js";
import type { SessionRepository } from "../persistence/sessions.js";
import type { SessionController } from "./sessionController.js";
import { resolveAllowedExistingDirectory } from "../security/pathPolicy.js";

export async function notifyInterruptedSessions(sessions: SessionRepository, api: Api): Promise<void> {
  for (const row of sessions.interrupted()) {
    try {
      const topic = row.threadId === null ? {} : { message_thread_id: row.threadId };
      await api.sendMessage(row.chatId,
        "Предыдущая работа агента была прервана перезапуском daemon. Чтобы продолжить диалог, отправьте: continue",
        topic);
      sessions.clearInterruption(row.id);
    } catch {
      // Retry the notice on the next daemon start.
    }
  }
}

export async function recoverPendingSessions(config: AppConfig, projects: ProjectRepository,
  sessions: SessionRepository, controller: SessionController, api: Api): Promise<void> {
  for (const row of sessions.pendingStarts()) {
    const project = projects.find(row.projectId);
    if (!project) { sessions.updateState(row.id, "failed", null, "Project not found during startup recovery"); continue; }
    try {
      const cwd = await resolveAllowedExistingDirectory(project.canonicalPath, config.workspaceRoots);
      const state = await controller.start(row, { cwd, thinking: row.thinking,
        maxTimeMs: row.maxTime, ...(row.agentRole ? { agentRole: row.agentRole } : {}),
        ...(row.provider ? { provider: row.provider } : {}), ...(row.model ? { model: row.model } : {}),
        ...(config.ompProfile ? { profile: config.ompProfile } : {}) });
      const status = state.sessionId ? `Сессия: ${state.sessionId.slice(0, 12)}` :
        "Контекст будет создан при первом запросе.";
      const topic = row.threadId === null ? {} : { message_thread_id: row.threadId };
      await api.sendMessage(row.chatId, `OMP запущен. ${status}`, topic);
    } catch (error) {
      sessions.updateState(row.id, "failed", null, error instanceof Error ? error.message : String(error));
      const topic = row.threadId === null ? {} : { message_thread_id: row.threadId };
      await api.sendMessage(row.chatId, `Не удалось запустить OMP: ${error instanceof Error ? error.message : String(error)}`,
        topic).catch(() => undefined);
    }
  }
}
