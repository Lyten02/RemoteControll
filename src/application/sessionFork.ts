import { realpath } from "node:fs/promises";
import { rollbackFork } from "./sessionForkRollback.js";
import type { ForkProgress } from "./sessionForkRollback.js";
import { stableCopy, validateFork } from "./sessionForkSnapshot.js";

export type ForkSourceState = "new" | "starting" | "idle" | "running" | "waiting_input" |
  "stopped" | "resumable" | "failed" | "archived";

export interface ForkSourceSession {
  logicalSessionId: string;
  ompSessionId: string;
  sessionFile: string;
  projectId: string;
  chatId: string;
  state: ForkSourceState;
  activeTurnId?: string;
}

export interface SessionForkInput {
  forkId: string;
  sourceLogicalSessionId: string;
  sourceOmpSessionId: string;
  sourceSessionFile: string;
  destinationDirectory: string;
  title: string;
  sourceTelegramMessageId?: number;
}

export interface ForkTopic {
  threadId: number;
}

export interface ForkSession {
  logicalSessionId: string;
}
export interface ForkResumeResult {
  sessionFile: string;
}

export interface SourceForkReservation {
  release(): void | Promise<void>;
}


export interface ForkCreationContext {
  forkId: string;
  parentSessionId: string;
  sourceOmpSessionId: string;
  chatId: string;
  projectId: string;
  title: string;
  snapshotPath: string;
  forkedAt: number;
  sourceTelegramMessageId: number | null;
}

export interface ForkSessionCreation extends ForkCreationContext {
  threadId: number;
}

export interface ForkProvenance extends ForkSessionCreation {
  forkedSessionId: string;
}

export interface SessionForkResult {
  forkId: string;
  logicalSessionId: string;
  threadId: number;
  snapshotPath: string;
}

export interface SessionForkDependencies {
  snapshotRoot: string;
  getSource(logicalSessionId: string): ForkSourceSession | undefined | Promise<ForkSourceSession | undefined>;
  reserveSource(logicalSessionId: string): Promise<SourceForkReservation>;
  isAllowedSourcePath(canonicalPath: string, source: ForkSourceSession): boolean | Promise<boolean>;
  createTopic(context: ForkCreationContext): Promise<ForkTopic>;
  deleteTopic(chatId: string, threadId: number): Promise<void>;
  createSession(context: ForkSessionCreation): Promise<ForkSession>;
  stopSession(logicalSessionId: string): Promise<void>;
  deleteSession(logicalSessionId: string): Promise<void>;
  resumeSession(logicalSessionId: string, snapshotPath: string): Promise<ForkResumeResult>;
  saveProvenance(provenance: ForkProvenance): void | Promise<void>;
  deleteProvenance(forkId: string): void | Promise<void>;
  now?: () => number;
}



export class SessionForkService {
  constructor(private readonly dependencies: SessionForkDependencies) {}

  async fork(input: SessionForkInput,
    onPrepared?: (session: ForkSession) => Promise<void>): Promise<SessionForkResult> {
    const reservation = await this.dependencies.reserveSource(input.sourceLogicalSessionId);
    try { return await this.forkReserved(input, onPrepared); }
    finally { await reservation.release(); }
  }

  private async forkReserved(input: SessionForkInput,
    onPrepared?: (session: ForkSession) => Promise<void>): Promise<SessionForkResult> {
    const validated = await validateFork(this.dependencies, input);
    const copied = await stableCopy(validated);
    const progress: ForkProgress = { ...copied, provenanceAttempted: false };
    try {
      const context: ForkCreationContext = {
        forkId: input.forkId, parentSessionId: validated.source.logicalSessionId,
        sourceOmpSessionId: validated.source.ompSessionId, chatId: validated.source.chatId,
        projectId: validated.source.projectId, title: input.title.trim(), snapshotPath: copied.snapshotPath,
        forkedAt: this.dependencies.now?.() ?? Date.now(),
        sourceTelegramMessageId: input.sourceTelegramMessageId ?? null,
      };
      progress.topic = await this.dependencies.createTopic(context);
      const sessionContext: ForkSessionCreation = { ...context, threadId: progress.topic.threadId };
      const created = await this.dependencies.createSession(sessionContext);
      if (!created.logicalSessionId || created.logicalSessionId === validated.source.logicalSessionId)
        throw new Error("Fork session identity is invalid");
      progress.session = created;
      const resumed = await this.dependencies.resumeSession(created.logicalSessionId, copied.snapshotPath);
      if (await realpath(resumed.sessionFile) !== copied.snapshotPath)
        throw new Error("Fork resumed a different session file");
      progress.provenanceAttempted = true;
      await this.dependencies.saveProvenance({ ...sessionContext, forkedSessionId: created.logicalSessionId });
      await onPrepared?.(created);
      return { forkId: input.forkId, logicalSessionId: created.logicalSessionId,
        threadId: progress.topic.threadId, snapshotPath: copied.snapshotPath };
    } catch (failure) {
      return rollbackFork(this.dependencies, input, validated.source, progress, failure);
    }
  }
}
