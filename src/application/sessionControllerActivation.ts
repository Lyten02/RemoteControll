import type { OmpState } from "../omp/port.js";
import type { TopicSessionRecord } from "../persistence/sessions.js";
import { lifecycleError, type SessionLifecycles, type SessionLifecycleSlot } from "./sessionLifecycle.js";
import type { ActiveSession } from "./sessionTurn.js";

export class SessionActivationDeferredError extends Error {
  constructor(message: string) { super(message); this.name = "SessionActivationDeferredError"; }
}

export class SessionForkReservations {
  private readonly sessionIds = new Set<string>();

  assertAvailable(sessionId: string): void {
    if (this.sessionIds.has(sessionId)) throw new SessionActivationDeferredError("Session is reserved for fork snapshot");
  }

  reserve(sessionId: string, active: ReadonlyMap<string, ActiveSession>): { release(): void } {
    if (this.sessionIds.has(sessionId)) throw new Error("Session is already reserved for fork snapshot");
    if (active.has(sessionId)) throw new Error("Source session must be inactive before fork snapshot");
    this.sessionIds.add(sessionId);
    let released = false;
    return { release: () => {
      if (released) return;
      released = true;
      this.sessionIds.delete(sessionId);
    } };
  }
}

export function assertResettable(session: ActiveSession | undefined): void {
  if (session?.streaming || session?.currentTurnId || session?.queue.length)
    throw new Error("Новый контекст недоступен, пока выполняется ответ или есть сообщения в очереди.");
}

export function activateSession(
  record: TopicSessionRecord,
  closing: boolean,
  reservations: SessionForkReservations,
  active: ReadonlyMap<string, ActiveSession>,
  lifecycles: SessionLifecycles<OmpState>,
  maxActive: number,
  launch: (slot: SessionLifecycleSlot<OmpState>) => Promise<OmpState>,
): Promise<OmpState> {
  if (closing) return Promise.reject(new SessionActivationDeferredError("Session controller is shutting down"));
  try { reservations.assertAvailable(record.id); } catch (error) {
    return Promise.reject(error instanceof Error ? error : new Error(String(error)));
  }
  const current = active.get(record.id);
  if (current) return Promise.resolve({ sessionId: current.record.sessionId, sessionFile: current.record.sessionFile,
    lifecycle: current.record.sessionId && current.record.sessionFile ? "ready" : "starting",
    ...(current.record.childPid === null ? {} : { childPid: current.record.childPid }) });
  const lifecycle = lifecycles.get(record.id);
  if (lifecycle?.state === "starting" && lifecycle.startup) return lifecycle.startup;
  if (lifecycles.countLive() >= maxActive)
    return Promise.reject(new SessionActivationDeferredError("Active session limit reached"));
  let slot: SessionLifecycleSlot<OmpState>;
  try { slot = lifecycles.begin(record.id); } catch (error) { return Promise.reject(lifecycleError(error)); }
  const activation = launch(slot);
  lifecycles.attachStartup(slot, activation);
  return activation;
}
