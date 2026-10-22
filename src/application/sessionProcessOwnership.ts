import type { OmpSessionPort } from "../omp/port.js";
import type { SessionRepository, TopicSessionRecord } from "../persistence/sessions.js";
import { inspectProcess, type ProcessIdentity, type ProcessOwnership } from "./processControl.js";

export class SessionProcessOwnership {
  private readonly owned = new Map<string, ProcessOwnership>();
  private closing = false;
  constructor(private readonly sessions: SessionRepository, private readonly daemonInstanceId: string,
    private readonly inspect: (pid: number) => Promise<ProcessIdentity | undefined> = inspectProcess) {}

  attach(port: OmpSessionPort, record: TopicSessionRecord, sessionIdentity: () => string,
    changed: (pid: number | null) => void): void {
    port.setProcessLifecycleHandler?.(async (event) => {
      if (event.type === "exit") {
        if (this.owned.get(record.id)?.pid !== event.pid) return;
        this.owned.delete(record.id); changed(null);
        if (!this.closing) this.sessions.clearProcess(record.id, event.pid);
        return;
      }
      if (this.closing) throw new Error("Session controller is shutting down");
      const actual = await this.inspect(event.pid);
      if (!actual) throw new Error(`Cannot identify spawned OMP process ${event.pid}`);
      if (this.closing) throw new Error("Session controller is shutting down");
      const owner: ProcessOwnership = { ...actual,
        sessionIdentity: sessionIdentity(), daemonInstanceId: this.daemonInstanceId };
      this.sessions.claimProcess(record.id, owner); this.owned.set(record.id, owner); changed(event.pid);
    });
  }

  pid(sessionId: string): number | null { return this.owned.get(sessionId)?.pid ?? null; }
  beginShutdown(): void { this.closing = true; }
  clear(sessionId?: string): void { if (sessionId) this.owned.delete(sessionId); else this.owned.clear(); }
}
