import { rm, stat } from "node:fs/promises";
import type { CapabilityRepository } from "../persistence/capabilities.js";
import type { SessionRepository, TopicSessionRecord } from "../persistence/sessions.js";
import {
  inspectProcess, sameProcess, terminateProcessTree, type ProcessIdentity, type ProcessOwnership,
} from "./processControl.js";

export interface RecoveryProcessControl {
  inspect(pid: number): Promise<ProcessIdentity | undefined>;
  terminate(process: ProcessIdentity, graceMs: number): Promise<void>;
}

const systemProcesses: RecoveryProcessControl = { inspect: inspectProcess, terminate: terminateProcessTree };

function ownership(record: TopicSessionRecord): ProcessOwnership | undefined {
  if (record.childPid === null || !record.processStartedAt ||
      !record.processSessionIdentity || !record.processExecutable || !record.daemonInstanceId) return undefined;
  return {
    pid: record.childPid, startedAt: record.processStartedAt,
    sessionIdentity: record.processSessionIdentity, executable: record.processExecutable,
    daemonInstanceId: record.daemonInstanceId,
  };
}

export async function reconcileSessions(sessions: SessionRepository, daemonInstanceId: string,
  processes: RecoveryProcessControl = systemProcesses, graceMs = 5_000): Promise<void> {
  const errors: unknown[] = [];
  for (const session of sessions.running()) {
    const expected = ownership(session);
    if (!expected) {
      sessions.updateState(session.id, "resumable", null, "Incomplete process ownership after daemon restart");
      continue;
    }
    const sessionIdentity = session.sessionId ?? session.id;
    if (expected.sessionIdentity !== sessionIdentity) {
      sessions.updateState(session.id, "resumable", null, "Persisted process owner does not match its session");
      continue;
    }
    const actual = await processes.inspect(expected.pid);
    if (!actual) {
      sessions.updateState(session.id, "resumable", null, "Agent process exited before daemon recovery");
      continue;
    }
    if (!sameProcess(actual, expected)) {
      sessions.updateState(session.id, "resumable", null, "Process ownership mismatch after daemon restart");
      continue;
    }
    const owner = expected.daemonInstanceId === daemonInstanceId ? "current" : "previous";
    try {
      await processes.terminate(actual, graceMs);
      sessions.updateState(session.id, "resumable", null, `Stopped orphan from ${owner} daemon instance`);
    } catch (error) {
      sessions.updateState(session.id, "failed", expected.pid,
        `Failed to stop owned orphan: ${error instanceof Error ? error.message : String(error)}`);
      errors.push(error);
    }
  }
  if (errors.length) throw new AggregateError(errors, "Failed to stop owned orphan processes during recovery");
}

export function expireCapabilities(repositories: CapabilityRepository[]): void {
  for (const repository of repositories) repository.expire();
}

export async function removePartial(path: string): Promise<void> {
  const info = await stat(path).catch(() => undefined);
  if (info?.isFile() && path.endsWith(".partial")) await rm(path, { force: true });
}
