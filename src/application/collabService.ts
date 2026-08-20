import type { SessionController } from "./sessionController.js";
import { CollabHost } from "../collab/host.js";
import type { CollabLinks } from "../collab/protocol.js";

interface AgentEventPayload { sessionId: string; event: unknown }
interface SessionPayload { sessionId: string }

export class CollabService {
  private readonly hosts = new Map<string, CollabHost>();
  constructor(private readonly sessions: SessionController) {
    sessions.on("agentEvent", (payload: AgentEventPayload) => this.hosts.get(payload.sessionId)?.handleAgentEvent(payload.event));
    sessions.on("sessionClosed", (payload: SessionPayload) => void this.stop(payload.sessionId, "session closed"));
    sessions.on("sessionIdentityChanged", (payload: SessionPayload) => void this.stop(payload.sessionId, "session switched"));
  }

  async share(sessionId: string): Promise<CollabLinks> {
    const existing = this.hosts.get(sessionId)?.links(); if (existing) return existing;
    const info = await this.sessions.activeInfo(sessionId);
    if (!info) throw new Error("Сессия не запущена. Используйте /resume и повторите /share.");
    if (!info.sessionFile.endsWith(".jsonl")) throw new Error("OMP Collab доступен только для активной OMP-сессии.");
    const host = new CollabHost(sessionId, info.ompSessionId, info.sessionFile, info.cwd, info.title, this.sessions,
      () => { if (this.hosts.get(sessionId) === host) this.hosts.delete(sessionId); });
    this.hosts.set(sessionId, host);
    try { return await host.start(); }
    catch (error) { this.hosts.delete(sessionId); await host.stop("startup failed"); throw error; }
  }

  async stop(sessionId: string, reason = "host stopped"): Promise<boolean> {
    const host = this.hosts.get(sessionId); if (!host) return false;
    this.hosts.delete(sessionId); await host.stop(reason); return true;
  }

  async close(): Promise<void> {
    const hosts = [...this.hosts.values()]; this.hosts.clear();
    await Promise.all(hosts.map((host) => host.stop("bot stopped")));
  }
}
