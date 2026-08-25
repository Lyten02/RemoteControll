import type { OmpAvailableModel, OmpState } from "../omp/port.js";
import type { SessionRepository } from "../persistence/sessions.js";
import type { ActiveSession } from "./sessionTurn.js";

function configurable(active: ReadonlyMap<string, ActiveSession>, sessionId: string): ActiveSession {
  const session = active.get(sessionId);
  if (!session) throw new Error("Агентская сессия не запущена");
  if (session.streaming) throw new Error("Дождитесь завершения текущего ответа перед сменой настроек.");
  return session;
}

export function availableModels(active: ReadonlyMap<string, ActiveSession>, sessionId: string): Promise<OmpAvailableModel[]> {
  const session = active.get(sessionId);
  if (!session) throw new Error("Агентская сессия не запущена");
  if (!session.port.getAvailableModels) throw new Error("Текущая версия OMP не поддерживает список моделей");
  return session.port.getAvailableModels();
}

export async function setSessionModel(active: ReadonlyMap<string, ActiveSession>, sessions: SessionRepository,
  sessionId: string, provider: string, modelId: string): Promise<OmpState> {
  const session = configurable(active, sessionId);
  if (!session.port.setModel) throw new Error("Текущая версия OMP не поддерживает смену модели");
  const state = await session.port.setModel(provider, modelId);
  sessions.updateModel(sessionId, provider, modelId);
  session.record = { ...session.record, provider, model: modelId, agentRole: "custom" };
  return state;
}

export async function setSessionThinking(active: ReadonlyMap<string, ActiveSession>, sessions: SessionRepository,
  sessionId: string, thinking: string): Promise<OmpState> {
  const session = configurable(active, sessionId);
  if (!session.port.setThinkingLevel) throw new Error("Текущая версия OMP не поддерживает смену размышления");
  const state = await session.port.setThinkingLevel(thinking);
  sessions.updateThinking(sessionId, thinking);
  session.record = { ...session.record, thinking };
  return state;
}
