import type { SessionController } from "./sessionController.js";
import { CollabHost } from "../collab/host.js";
import type { CollabLinks } from "../collab/protocol.js";

interface AgentEventPayload { sessionId: string; event: unknown }
interface SessionPayload { sessionId: string }

interface InFlightShare {
  promise: Promise<CollabLinks>;
  aborted: boolean;
  host?: CollabHost;
}

export class CollabService {
  private readonly hosts = new Map<string, CollabHost>();
  private readonly starting = new Map<string, InFlightShare>();
  constructor(private readonly sessions: SessionController) {
    sessions.on("agentEvent", (payload: AgentEventPayload) => this.hosts.get(payload.sessionId)?.handleAgentEvent(payload.event));
    sessions.on("sessionClosed", (payload: SessionPayload) => void this.stop(payload.sessionId, "session closed"));
    sessions.on("sessionIdentityChanged", (payload: SessionPayload) => void this.stop(payload.sessionId, "session switched"));
  }

  async share(sessionId: string): Promise<CollabLinks> {
    const existing = this.hosts.get(sessionId)?.links();
    if (existing) return existing;
    const inFlight = this.starting.get(sessionId);
    if (inFlight) return inFlight.promise;

    const entry: InFlightShare = { promise: Promise.resolve({} as CollabLinks), aborted: false };
    entry.promise = (async () => {
      try {
        const info = await this.sessions.activeInfo(sessionId);
        if (entry.aborted) throw new Error("Collab sharing cancelled");
        if (!info) throw new Error("Сессия не запущена. Используйте /resume и повторите /share.");
        if (!info.sessionFile.endsWith(".jsonl")) throw new Error("OMP Collab доступен только для активной OMP-сессии.");
        const host = new CollabHost(sessionId, info.ompSessionId, info.sessionFile, info.cwd, info.title, this.sessions,
          () => { if (this.hosts.get(sessionId) === host) this.hosts.delete(sessionId); });
        entry.host = host;
        if (entry.aborted) {
          await host.stop("startup cancelled");
          throw new Error("Collab sharing cancelled");
        }
        const links = await host.start();
        if (entry.aborted) {
          await host.stop("startup cancelled");
          throw new Error("Collab sharing cancelled");
        }
        this.hosts.set(sessionId, host);
        return links;
      } catch (error) {
        if (entry.host) {
          if (this.hosts.get(sessionId) === entry.host) this.hosts.delete(sessionId);
          await entry.host.stop("startup failed").catch(() => undefined);
        }
        throw error;
      } finally {
        if (this.starting.get(sessionId) === entry) this.starting.delete(sessionId);
      }
    })();
    this.starting.set(sessionId, entry);
    return entry.promise;
  }

  async stop(sessionId: string, reason = "host stopped"): Promise<boolean> {
    let stoppedAny = false;
    const inFlight = this.starting.get(sessionId);
    if (inFlight) {
      inFlight.aborted = true;
      stoppedAny = true;
      if (inFlight.host) await inFlight.host.stop(reason).catch(() => undefined);
    }
    const host = this.hosts.get(sessionId);
    if (host) {
      if (this.hosts.get(sessionId) === host) this.hosts.delete(sessionId);
      await host.stop(reason).catch(() => undefined);
      stoppedAny = true;
    }
    return stoppedAny;
  }

  async close(): Promise<void> {
    const sessionIds = new Set([...this.hosts.keys(), ...this.starting.keys()]);
    await Promise.all([...sessionIds].map((id) => this.stop(id, "bot stopped")));
  }
}
