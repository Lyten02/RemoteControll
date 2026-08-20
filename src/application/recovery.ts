import { rm, stat } from "node:fs/promises";
import type { CapabilityRepository } from "../persistence/capabilities.js";
import type { SessionRepository } from "../persistence/sessions.js";

function processMatches(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

export function reconcileSessions(sessions: SessionRepository): void {
  for (const session of sessions.running()) {
    const valid = session.childPid !== null && processMatches(session.childPid);
    if (!valid) sessions.updateState(session.id, "resumable", null, "Recovered after daemon restart");
  }
}

export function expireCapabilities(repositories: CapabilityRepository[]): void {
  for (const repository of repositories) repository.expire();
}

export async function removePartial(path: string): Promise<void> {
  const info = await stat(path).catch(() => undefined);
  if (info?.isFile() && path.endsWith(".partial")) await rm(path, { force: true });
}
