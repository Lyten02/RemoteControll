import type { EventEmitter } from "node:events";
import { hasSessionIdentity, type OmpSessionPort, type OmpState } from "../omp/port.js";
import type { SessionRepository } from "../persistence/sessions.js";
import type { SessionLifecycles } from "./sessionLifecycle.js";
import type { ActiveSession } from "./sessionTurn.js";
import type { SessionMirrorService } from "./sessionMirrorService.js";

export async function resetActiveSession(sessionId: string, active: Map<string, ActiveSession>,
  sessions: SessionRepository, lifecycles: SessionLifecycles<OmpState>, mirror: SessionMirrorService | undefined,
  emitter: EventEmitter): Promise<OmpState> {
  const session = active.get(sessionId); if (!session) throw new Error("Сессия не запущена");
  const port = session.port as OmpSessionPort & { newSession?(): Promise<OmpState> };
  if (!port.newSession) throw new Error("Адаптер не поддерживает сброс контекста");
  const state = await port.newSession();
  if (hasSessionIdentity(state)) sessions.updateIdentity(sessionId, state.sessionId, state.sessionFile);
  else sessions.markStarting(sessionId, session.record.childPid);
  session.record = { ...session.record, sessionId: state.sessionId, sessionFile: state.sessionFile,
    state: hasSessionIdentity(state) ? "idle" : "starting" };
  const slot = lifecycles.get(sessionId);
  if (slot && !hasSessionIdentity(state)) lifecycles.markStarting(slot);
  emitter.emit("sessionIdentityChanged", { sessionId });
  void mirror?.sync(sessionId, session.cwd);
  return state;
}
