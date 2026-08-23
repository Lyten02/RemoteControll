import type { OmpSessionPort } from "../omp/port.js";
import type { SessionRepository } from "../persistence/sessions.js";
import type { SessionLifecycles } from "./sessionLifecycle.js";
import type { ActiveSession } from "./sessionTurn.js";
import type { SessionProcessOwnership } from "./sessionProcessOwnership.js";
import type { OmpState } from "../omp/port.js";
import { lifecycleError } from "./sessionLifecycle.js";

function deadline(milliseconds: number): Promise<false> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), milliseconds);
    timer.unref?.();
  });
}

export async function shutdownPorts(ports: OmpSessionPort[], streaming: Set<OmpSessionPort>,
  graceMs: number): Promise<Set<OmpSessionPort>> {
  const graceful = Promise.allSettled(ports.map(async (port) => {
    if (streaming.has(port)) await port.abort().catch(() => undefined);
    await port.close();
  }));
  const settled = await Promise.race([graceful, deadline(graceMs)]);
  const forced = settled === false ? ports : ports.filter((_, index) => settled[index]?.status === "rejected");
  if (forced.length === 0) return new Set();
  const result = await Promise.race([
    Promise.allSettled(forced.map((port) => port.forceClose?.() ?? port.close())),
    deadline(Math.min(graceMs, 2_000)),
  ]);
  if (result === false) return new Set(forced);
  return new Set(forced.filter((_, index) => result[index]?.status === "rejected"));
}

export async function shutdownSessions(active: Map<string, ActiveSession>, ports: Map<string, OmpSessionPort>,
  lifecycles: SessionLifecycles<OmpState>, ownership: SessionProcessOwnership, sessions: SessionRepository,
  graceMs: number, emit: (event: string, payload: unknown) => boolean): Promise<void> {
  const ids = [...ports.keys()]; const streaming = new Set<OmpSessionPort>();
  for (const [id, session] of active) {
    session.queue.length = 0; if (session.streaming) streaming.add(session.port); lifecycles.cancel(id);
  }
  for (const id of ids) lifecycles.cancel(id);
  const failed = await shutdownPorts([...ports.values()], streaming, graceMs);
  for (const id of ids) {
    const current = active.get(id); const wasActive = current !== undefined; const forceFailed = failed.has(ports.get(id)!);
    const resumable = Boolean(current?.record.sessionId && current.record.sessionFile);
    sessions.updateState(id, wasActive && !forceFailed ? (resumable ? "resumable" : "stopped") : "failed", null,
      forceFailed ? "Agent process tree survived forced shutdown" :
        wasActive ? "Daemon shutdown" : "Daemon shutdown during startup");
    const slot = lifecycles.get(id); if (slot) lifecycles.finishStop(slot);
    emit("sessionClosed", { sessionId: id });
  }
  active.clear(); ports.clear(); ownership.clear();
}

export function stopSession(id: string, active: Map<string, ActiveSession>, ports: Map<string, OmpSessionPort>,
  lifecycles: SessionLifecycles<OmpState>, sessions: SessionRepository,
  emit: (event: string, payload: unknown) => boolean): Promise<void> {
  const current = lifecycles.get(id); if (current?.state === "archived") return Promise.resolve();
  if (current?.stop) return current.stop;
  const slot = lifecycles.cancel(id); const stopping = (async () => {
    await slot.startup?.catch(() => undefined);
    const session = active.get(id); const port = session?.port ?? ports.get(id);
    if (port) {
      if (session) session.queue.length = 0; let abortError: unknown;
      if (session?.streaming) try { await port.abort(); } catch (error) { abortError = error; }
      await port.close(); active.delete(id); ports.delete(id);
      if (abortError !== undefined) throw lifecycleError(abortError);
      if (session) {
        const state = session.record.sessionId && session.record.sessionFile ? "resumable" : "stopped";
        sessions.updateState(id, state, null); emit("sessionClosed", { sessionId: id });
      }
    }
    lifecycles.finishStop(slot);
  })().finally(() => lifecycles.clearStop(slot));
  lifecycles.attachStop(slot, stopping); return stopping;
}
