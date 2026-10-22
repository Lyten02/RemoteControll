import { EventEmitter } from "node:events";
import { hasSessionIdentity, type OmpAvailableModel, type OmpSessionPort, type OmpStartOptions, type OmpState } from "../omp/port.js";
import type { PromptContent } from "../omp/rpcTypes.js";
import type { SessionRepository, TopicSessionRecord } from "../persistence/sessions.js";
import type { InboundEnvelope } from "../telegram/inboundEnvelope.js";
import { buildPromptContent } from "./promptEnvelope.js";
import { SessionLifecycles, type SessionLifecycleSlot } from "./sessionLifecycle.js";
import { configureSessionPort } from "./sessionIo.js";
import { SessionProcessOwnership } from "./sessionProcessOwnership.js";
import { shutdownSessions, stopSession } from "./sessionShutdown.js";
import { runSessionTurn, type ActiveSession } from "./sessionTurn.js";
import type { SessionMirrorService } from "./sessionMirrorService.js";
import { resetActiveSession } from "./sessionReset.js";
import { availableModels, setSessionModel, setSessionThinking } from "./sessionConfiguration.js";
import { activateSession, assertResettable, SessionActivationDeferredError, SessionForkReservations } from "./sessionControllerActivation.js";
export interface SessionActivationOptions extends OmpStartOptions { resumeFile?: string; replaceSaved?: boolean; queueId?: string } export class SessionController extends EventEmitter {
  private readonly active = new Map<string, ActiveSession>(); private readonly lifecycles = new SessionLifecycles<OmpState>();
  private readonly ports = new Map<string, OmpSessionPort>(); private readonly ownership: SessionProcessOwnership;
  private readonly forkReservations = new SessionForkReservations();
  private closing = false; private shutdownPromise?: Promise<void>;
  constructor(private readonly sessions: SessionRepository, private readonly createPort: () => OmpSessionPort,
    private readonly maxActive: number, private readonly maxQueued: number,
    private readonly executeHostTool?: (record: TopicSessionRecord, cwd: string, input: unknown) => Promise<string>,
    daemonInstanceId = "standalone", inspectProcess?: ConstructorParameters<typeof SessionProcessOwnership>[2],
    private readonly shutdownGraceMs = 5_000, private readonly mirror?: SessionMirrorService) { super();
    this.ownership = new SessionProcessOwnership(sessions, daemonInstanceId, inspectProcess); }
  async start(record: TopicSessionRecord, options: OmpStartOptions): Promise<OmpState> { return this.activate(record, (slot) => this.launchPort(record, options.cwd, slot, (port) => port.start(options))); }
  private async launchPort(record: TopicSessionRecord, cwd: string, slot: SessionLifecycleSlot<OmpState>,
    launch: (port: OmpSessionPort) => Promise<OmpState>, validate?: (state: OmpState) => void): Promise<OmpState> {
    const port = this.createPort(); this.ports.set(record.id, port);
    this.ownership.attach(port, record, () => this.active.get(record.id)?.record.sessionId ?? record.id,
      (childPid) => { const active = this.active.get(record.id); if (active) active.record = { ...active.record, childPid }; });
    configureSessionPort(port, record, cwd, this.executeHostTool, this.emit.bind(this));
    try {
      this.sessions.updateState(record.id, "starting", null);
      const state = await launch(port);
      if (slot.cancelled || this.closing) throw new Error("Session startup cancelled");
      const childPid = this.ownership.pid(record.id) ?? state.childPid ?? null;
      const persistedState = childPid === null ? state : { ...state, childPid };
      validate?.(state);
      if (hasSessionIdentity(persistedState)) this.sessions.markStarted(record.id, persistedState);
      else this.sessions.markStarting(record.id, childPid);
      this.active.set(record.id, { port, record: { ...record, sessionId: state.sessionId,
        sessionFile: state.sessionFile, childPid,
        state: hasSessionIdentity(state) ? "idle" : "starting", lastError: null }, cwd, queue: [], streaming: false });
      if (hasSessionIdentity(state)) this.lifecycles.markIdle(slot); else this.lifecycles.markStarting(slot);
      void this.mirror?.sync(record.id, cwd);
      return { ...state, ...(childPid === null ? {} : { childPid }) };
    } catch (error) {
      if (slot.cancelled || this.closing) throw error; await port.close().catch(() => undefined); this.ports.delete(record.id);
      try { this.sessions.updateState(record.id, "failed", null, error instanceof Error ? error.message : String(error)); }
      catch { /* Preserve the startup error when persistence is unavailable. */ } this.lifecycles.markInactive(slot);
      throw error;
    }
  }
  private activate(record: TopicSessionRecord, launch: (slot: SessionLifecycleSlot<OmpState>) => Promise<OmpState>): Promise<OmpState> { return activateSession(record, this.closing, this.forkReservations, this.active, this.lifecycles, this.maxActive, launch); }
  async resumeExisting(record: TopicSessionRecord, options: OmpStartOptions & { resumeFile: string }): Promise<OmpState> {
    return this.activate(record, (slot) => this.launchPort(record, options.cwd, slot, (port) => port.resume(options), (state) => {
      if (state.sessionFile !== options.resumeFile && state.sessionId !== record.sessionId)
        throw new Error("Resumed OMP identity mismatch");
    }));
  }
  async reset(sessionId: string): Promise<OmpState> { if (this.closing) throw new Error("Session controller is shutting down"); assertResettable(this.active.get(sessionId)); return resetActiveSession(sessionId, this.active, this.sessions, this.lifecycles, this.mirror, this); }
  isActive(sessionId: string): boolean { return this.active.has(sessionId); }
  isBusy(sessionId: string): boolean { const session = this.active.get(sessionId); return Boolean(session?.streaming || session?.currentTurnId || session?.queue.length); }
  async activeInfo(sessionId: string): Promise<{ cwd: string; sessionFile: string; title: string; ompSessionId: string } | undefined> { await this.lifecycles.get(sessionId)?.startup?.catch(() => undefined); const s = this.active.get(sessionId); return s?.record.sessionFile && s.record.sessionId ? { cwd: s.cwd, sessionFile: s.record.sessionFile, title: s.record.title, ompSessionId: s.record.sessionId } : undefined; }
  async state(sessionId: string): Promise<unknown> { const s = this.active.get(sessionId); if (!s) throw new Error("Агентская сессия не запущена"); return s.port.getState(); }
  availableModels(sessionId: string): Promise<OmpAvailableModel[]> { return availableModels(this.active, sessionId); }
  setModel(sessionId: string, provider: string, modelId: string): Promise<OmpState> { return setSessionModel(this.active, this.sessions, sessionId, provider, modelId); }
  setThinking(sessionId: string, thinking: string): Promise<OmpState> { return setSessionThinking(this.active, this.sessions, sessionId, thinking); }
  acceptCollab(sessionId: string, text: string, guest: string): Promise<"sent" | "queued"> {
    if (this.closing) return Promise.reject(new Error("Session controller is shutting down"));
    try { this.forkReservations.assertAvailable(sessionId); } catch (error) { return Promise.reject(error instanceof Error ? error : new Error(String(error))); }
    const session = this.active.get(sessionId); return session ? this.enqueue(session, [`[OMP Collab · ${guest}]\n${text}`]) : Promise.reject(new Error("Агентская сессия не запущена"));
  }
  acceptScheduled(sessionId: string, prompt: string, turnId = ""): Promise<"sent" | "queued"> {
    if (this.closing) return Promise.reject(new Error("Session controller is shutting down"));
    try { this.forkReservations.assertAvailable(sessionId); } catch (error) { return Promise.reject(error instanceof Error ? error : new Error(String(error))); }
    const session = this.active.get(sessionId); return session ? this.enqueue(session, [prompt], turnId) : Promise.reject(new Error("Агентская сессия не запущена"));
  }
  async abortCollab(sessionId: string): Promise<void> { return this.abort(sessionId); }
  async abort(sessionId: string): Promise<void> {
    if (this.closing) throw new Error("Session controller is shutting down");
    const s = this.active.get(sessionId); if (!s) throw new Error("Агентская сессия не запущена"); await s.port.abort();
  }
  async abortTurn(sessionId: string, turnId: string): Promise<boolean> { const session = this.active.get(sessionId); if (!session || session.currentTurnId !== turnId) return false; await session.port.abort(); return true; }
  activeTurnId(sessionId: string): string | undefined { return this.active.get(sessionId)?.currentTurnId; }
  reserveForFork(sessionId: string): { release(): void } { return this.forkReservations.reserve(sessionId, this.active); }
  async accept(sessionId: string, envelopes: InboundEnvelope[], options?: SessionActivationOptions): Promise<"sent" | "queued"> {
    if (this.closing) throw new Error("Session controller is shutting down");
    this.forkReservations.assertAvailable(sessionId);
    let session = this.active.get(sessionId);
    if (!session) {
      const record = this.sessions.find(sessionId);
      if (!record || record.state === "archived" || !options) throw new Error("Агентская сессия не запущена. Используйте /resume или /reset.");
      if (record.sessionFile && !options.replaceSaved) {
        if (!options.resumeFile) throw new Error("Сохранённую сессию нельзя возобновить выбранным агентом. Используйте /reset.");
        await this.resumeExisting(record, { ...options, resumeFile: options.resumeFile });
      } else await this.start(record, options);
      session = this.active.get(sessionId);
      if (!session) throw new Error("Агентская сессия не запущена");
    }
    return this.enqueue(session, await buildPromptContent(envelopes, session.cwd), options?.queueId);
  }
  removeQueued(sessionId: string, queueId: string): boolean {
    const queue = this.active.get(sessionId)?.queue; if (!queue) return false;
    const index = queue.findIndex((item) => item.id === queueId);
    if (index < 0) return false; queue.splice(index, 1); return true;
  }
  private async enqueue(session: ActiveSession, content: PromptContent[], queueId = ""): Promise<"sent" | "queued"> {
    if (this.lifecycles.isStopping(session.record.id)) throw new Error("Сессия останавливается");
    if (session.streaming) {
      if (session.queue.length >= this.maxQueued) throw new SessionActivationDeferredError("Prompt queue is full");
      session.queue.push({ id: queueId, content }); return "queued";
    }
    await this.dispatch(session, { id: queueId, content }); return "sent";
  }
  private dispatch(session: ActiveSession, turn: import("./sessionTurn.js").QueuedTurn): Promise<void> {
    return runSessionTurn(session, turn, {
      sessions: this.sessions, lifecycles: this.lifecycles, executeHostTool: this.executeHostTool,
      closing: () => this.closing, current: (value) => this.active.get(value.record.id) === value,
      remove: (id) => { this.active.delete(id); this.ports.delete(id); },
      emit: this.emit.bind(this), dispatch: (value, next) => { void this.dispatch(value, next); },
      syncMirror: (id, cwd) => this.mirror?.sync(id, cwd) ?? Promise.resolve(),
    });
  }
  async syncMirror(sessionId: string): Promise<void> { await this.mirror?.sync(sessionId, this.active.get(sessionId)?.cwd); }
  async stop(sessionId: string): Promise<void> {
    const cwd = this.active.get(sessionId)?.cwd;
    await stopSession(sessionId, this.active, this.ports, this.lifecycles, this.sessions, this.emit.bind(this));
    await this.mirror?.sync(sessionId, cwd);
  }
  shutdown(): Promise<void> {
    if (this.shutdownPromise) return this.shutdownPromise;
    this.closing = true; this.ownership.beginShutdown();
    const active = [...this.active.entries()].map(([id, value]) => ({ id, cwd: value.cwd }));
    this.shutdownPromise = (async () => {
      const errors: unknown[] = [];
      try { await shutdownSessions(this.active, this.ports, this.lifecycles, this.ownership, this.sessions, this.shutdownGraceMs, this.emit.bind(this)); } catch (error) { errors.push(error); }
      for (const session of active) { if (!this.ports.has(session.id)) try { await this.mirror?.sync(session.id, session.cwd); } catch (error) { errors.push(error); } }
      try { await this.mirror?.close(); } catch (error) { errors.push(error); }
      if (errors.length) throw new AggregateError(errors, "Session controller shutdown failed");
    })();
    return this.shutdownPromise;
  }
}
