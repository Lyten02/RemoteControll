import { rm } from "node:fs/promises";
import type {
  ForkSourceSession,
  ForkTopic,
  ForkSession,
  SessionForkDependencies,
  SessionForkInput,
} from "./sessionFork.js";
import type { ForkSnapshot } from "./sessionForkSnapshot.js";

export interface ForkProgress extends ForkSnapshot {
  topic?: ForkTopic;
  session?: ForkSession;
  provenanceAttempted: boolean;
}

function primaryError(value: unknown): Error {
  return value instanceof Error ? value : new Error(
    typeof value === "string" ? value : "Session fork failed",
  );
}

async function runRollback(operation: () => void | Promise<void>, failures: Error[]): Promise<void> {
  try { await operation(); }
  catch (error) { failures.push(primaryError(error)); }
}

export async function rollbackFork(dependencies: SessionForkDependencies,
  input: SessionForkInput, source: ForkSourceSession, progress: ForkProgress,
  failure: unknown): Promise<never> {
  const failures: Error[] = []; let canRemoveCreatedResources = true;
  if (progress.provenanceAttempted) {
    try { await dependencies.deleteProvenance(input.forkId); }
    catch (error) { failures.push(primaryError(error)); canRemoveCreatedResources = false; }
  }
  if (progress.session) {
    try { await dependencies.stopSession(progress.session.logicalSessionId); }
    catch (error) { failures.push(primaryError(error)); canRemoveCreatedResources = false; }
  }
  if (canRemoveCreatedResources && progress.topic) {
    try { await dependencies.deleteTopic(source.chatId, progress.topic.threadId); }
    catch (error) { failures.push(primaryError(error)); canRemoveCreatedResources = false; }
  }
  if (canRemoveCreatedResources && progress.session) {
    try { await dependencies.deleteSession(progress.session.logicalSessionId); }
    catch (error) { failures.push(primaryError(error)); canRemoveCreatedResources = false; }
  }
  if (canRemoveCreatedResources) {
    await runRollback(() => rm(progress.snapshotPath, { force: true }), failures);
    await runRollback(() => rm(progress.temporaryPath, { force: true }), failures);
  }
  const error = primaryError(failure);
  if (failures.length) throw new AggregateError([error, ...failures],
    `${error.message}; fork rollback failed: ${failures.map((item) => item.message).join("; ")}`, { cause: error });
  throw error;
}
