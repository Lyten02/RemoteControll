import { EventEmitter } from "node:events";
import type { OmpSessionPort, OmpStartOptions, OmpState } from "../omp/port.js";
import type { PromptContent } from "../omp/rpcTypes.js";
import type { SessionRepository, TopicSessionRecord } from "../persistence/sessions.js";
import type { InboundEnvelope } from "../telegram/inboundEnvelope.js";
import { buildPromptEnvelope } from "./promptEnvelope.js";
import { latestAssistantText } from "../omp/assistantText.js";
interface ActiveSession { port: OmpSessionPort; record: TopicSessionRecord; cwd: string; queue: PromptContent[][]; streaming: boolean }
export interface SessionActivationOptions extends OmpStartOptions { resumeFile?: string; replaceSaved?: boolean }
function resultText(result: unknown): string | undefined {
  return result && typeof result === "object" && "text" in result && typeof result.text === "string" ? result.text : undefined;
}
export class SessionController extends EventEmitter {
  private readonly active = new Map<string, ActiveSession>();
  private readonly starting = new Map<string, Promise<OmpState>>();
  constructor(private readonly sessions: SessionRepository, private readonly createPort: () => OmpSessionPort,
    private readonly maxActive: number, private readonly maxQueued: number,
    private readonly executeHostTool?: (record: TopicSessionRecord, cwd: string, input: unknown) => Promise<string>) { super(); }
  async start(record: TopicSessionRecord, options: OmpStartOptions): Promise<OmpState> {
    return this.activate(record, () => this.launchPort(record, options.cwd, (port) => port.start(options)));
  }
  private async launchPort(record: TopicSessionRecord, cwd: string, launch: (port: OmpSessionPort) => Promise<OmpState>,
    validate?: (state: OmpState) => void): Promise<OmpState> {
    const port = this.createPort(); this.configureHostTool(port, record, cwd);
    try {
      this.sessions.updateState(record.id, "starting", null);
      const state = await launch(port); validate?.(state);
      this.sessions.markStarted(record.id, state, port.backend);
      this.active.set(record.id, { port, record: { ...record, sessionId: state.sessionId,
        sessionFile: state.sessionFile, childPid: state.childPid ?? null, backend: port.backend,
        state: "idle", lastError: null }, cwd, queue: [], streaming: false });
      return state;
    } catch (error) {
      await port.close().catch(() => undefined);
      try { this.sessions.updateState(record.id, "failed", null, error instanceof Error ? error.message : String(error)); }
      catch { /* Preserve the startup error when persistence is unavailable. */ }
      throw error;
    }
  }
  private activate(record: TopicSessionRecord, launch: () => Promise<OmpState>): Promise<OmpState> {
    const active = this.active.get(record.id);
    if (active) return Promise.resolve({ sessionId: active.record.sessionId!, sessionFile: active.record.sessionFile!,
      ...(active.record.childPid === null ? {} : { childPid: active.record.childPid }) });
    const pending = this.starting.get(record.id); if (pending) return pending;
    if (this.active.size + this.starting.size >= this.maxActive) return Promise.reject(new Error("Active session limit reached"));
    const activation = launch().finally(() => { if (this.starting.get(record.id) === activation) this.starting.delete(record.id); });
    this.starting.set(record.id, activation); return activation;
  }
  async resumeExisting(record: TopicSessionRecord, options: OmpStartOptions & { resumeFile: string }): Promise<OmpState> {
    return this.activate(record, () => this.launchPort(record, options.cwd, (port) => port.resume(options), (state) => {
      if (state.sessionFile !== options.resumeFile && state.sessionId !== record.sessionId)
        throw new Error("Resumed OMP identity mismatch");
    }));
  }
  async reset(sessionId: string): Promise<OmpState> {
    const session = this.active.get(sessionId); if (!session) throw new Error("Сессия не запущена");
    const port = session.port as OmpSessionPort & { newSession?(): Promise<OmpState> };
    if (!port.newSession) throw new Error("Адаптер не поддерживает сброс контекста");
    const state = await port.newSession(); this.sessions.updateIdentity(sessionId, state.sessionId, state.sessionFile);
    session.record = { ...session.record, sessionId: state.sessionId, sessionFile: state.sessionFile };
    this.emit("sessionIdentityChanged", { sessionId });
    return state;
  }
  isActive(sessionId: string): boolean { return this.active.has(sessionId); }
  async activeInfo(sessionId: string): Promise<{ cwd: string; sessionFile: string; title: string; ompSessionId: string } | undefined> {
    await this.starting.get(sessionId); const s = this.active.get(sessionId); return s?.record.sessionFile && s.record.sessionId ? { cwd: s.cwd, sessionFile: s.record.sessionFile, title: s.record.title, ompSessionId: s.record.sessionId } : undefined;
  }
  async state(sessionId: string): Promise<unknown> {
    const s = this.active.get(sessionId); if (!s) throw new Error("Агентская сессия не запущена"); return s.port.getState();
  }
  acceptCollab(sessionId: string, text: string, guest: string): Promise<"sent" | "queued"> {
    const s = this.active.get(sessionId); return s ? this.enqueue(s, [`[OMP Collab · ${guest}]\n${text}`]) : Promise.reject(new Error("Агентская сессия не запущена"));
  }
  async abortCollab(sessionId: string): Promise<void> {
    const s = this.active.get(sessionId); if (!s) throw new Error("Агентская сессия не запущена"); await s.port.abort();
  }
  private configureHostTool(port: OmpSessionPort, record: TopicSessionRecord, cwd: string): void {
    if (this.executeHostTool) port.setHostToolHandler?.((input) => this.executeHostTool!(record, cwd, input));
    port.on("event", (event: unknown) => {
      if (!event || typeof event !== "object" || !("type" in event)) return;
      this.emit("agentEvent", { sessionId: record.id, event });
      if (event.type !== "agent_end" || !("isTerminal" in event) || event.isTerminal !== false) return;
      const text = latestAssistantText(event); if (text) this.emit("response", { sessionId: record.id, text });
    });
  }
  async accept(sessionId: string, envelopes: InboundEnvelope[], options?: SessionActivationOptions): Promise<"sent" | "queued"> {
    let session = this.active.get(sessionId);
    if (!session) {
      const record = this.sessions.find(sessionId);
      if (!record || !options) throw new Error("Агентская сессия не запущена. Используйте /resume или /reset.");
      if (record.sessionFile && !options.replaceSaved) {
        if (!options.resumeFile) throw new Error("Сохранённую сессию нельзя возобновить выбранным агентом. Используйте /reset.");
        await this.resumeExisting(record, { ...options, resumeFile: options.resumeFile });
      } else await this.start(record, options);
      session = this.active.get(sessionId);
      if (!session) throw new Error("Агентская сессия не запущена");
    }
    return this.enqueue(session, [buildPromptEnvelope(envelopes)]);
  }
  private async enqueue(session: ActiveSession, content: PromptContent[]): Promise<"sent" | "queued"> {
    if (session.streaming) {
      if (session.queue.length >= this.maxQueued) throw new Error("Prompt queue is full");
      session.queue.push(content); return "queued";
    }
    await this.dispatch(session, content); return "sent";
  }
  private async dispatch(session: ActiveSession, content: PromptContent[]): Promise<void> {
    session.streaming = true; this.sessions.updateState(session.record.id, "running", session.record.childPid);
    try {
      const result = await session.port.prompt(content);
      await this.sendAttachments(session, result);
      const state = await session.port.getState();
      if (state.sessionId !== session.record.sessionId || state.sessionFile !== session.record.sessionFile) {
        this.sessions.updateIdentity(session.record.id, state.sessionId, state.sessionFile);
        session.record = { ...session.record, sessionId: state.sessionId, sessionFile: state.sessionFile };
        this.emit("sessionIdentityChanged", { sessionId: session.record.id });
      }
      const text = resultText(result) ?? latestAssistantText(await session.port.getMessagesPage());
      this.emit("response", { sessionId: session.record.id, text });
    } catch (error) {
      this.active.delete(session.record.id); session.queue.length = 0;
      await session.port.close().catch(() => undefined);
      this.sessions.updateState(session.record.id, "failed", null, error instanceof Error ? error.message : String(error));
      this.emit("responseError", { sessionId: session.record.id, error });
      this.emit("sessionClosed", { sessionId: session.record.id });
      throw error;
    } finally {
      session.streaming = false;
      if (this.active.get(session.record.id) === session) {
        const next = session.queue.shift();
        if (next) void this.dispatch(session, next); else this.sessions.updateState(session.record.id, "idle", session.record.childPid);
      }
    }
  }
  private async sendAttachments(session: ActiveSession, result: unknown): Promise<void> {
    if (!this.executeHostTool || !result || typeof result !== "object" || !("attachments" in result) || !Array.isArray(result.attachments)) return;
    for (const attachment of result.attachments)
      await this.executeHostTool(session.record, session.cwd, { operation: "send_media", ...attachment });
  }
  async stop(sessionId: string): Promise<void> {
    const session = this.active.get(sessionId); if (!session) return;
    if (session.streaming) await session.port.abort(); await session.port.close();
    this.sessions.updateState(sessionId, "resumable", null); this.active.delete(sessionId);
    this.emit("sessionClosed", { sessionId });
  }
}
