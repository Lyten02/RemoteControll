import type { Api } from "grammy";
import type { AppConfig } from "../config/schema.js";
import type { ProjectRepository } from "../persistence/projects.js";
import type { SessionRepository } from "../persistence/sessions.js";
import type { SessionController } from "./sessionController.js";

export async function notifyInterruptedSessions(sessions: SessionRepository, api: Api): Promise<void> {
  for (const row of sessions.interrupted()) {
    try {
      await api.sendMessage(row.chatId,
        "Предыдущая работа агента была прервана перезапуском daemon. Чтобы продолжить диалог, отправьте: continue",
        { message_thread_id: row.threadId });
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
      const state = await controller.start(row, { cwd: project.canonicalPath, thinking: row.thinking,
        maxTimeMs: row.maxTime, ...(row.agentRole ? { agentRole: row.agentRole } : {}),
        ...(row.provider ? { provider: row.provider } : {}), ...(row.model ? { model: row.model } : {}),
        ...(config.ompProfile ? { profile: config.ompProfile } : {}) });
      const status = state.sessionId ? `Сессия: ${state.sessionId.slice(0, 12)}` :
        "Контекст будет создан при первом запросе.";
      await api.sendMessage(row.chatId, `OMP запущен. ${status}`,
        { message_thread_id: row.threadId });
    } catch (error) {
      await api.sendMessage(row.chatId, `Не удалось запустить OMP: ${error instanceof Error ? error.message : String(error)}`,
        { message_thread_id: row.threadId }).catch(() => undefined);
    }
  }
}
