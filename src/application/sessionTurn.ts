import { hasSessionIdentity, type OmpState } from "../omp/port.js";
import type { PromptContent } from "../omp/rpcTypes.js";
import { latestAssistantTextAcrossPages } from "../omp/assistantText.js";
import type { SessionRepository, TopicSessionRecord } from "../persistence/sessions.js";
import type { SessionLifecycles } from "./sessionLifecycle.js";
import { resultText, sendSessionAttachments, type HostToolExecutor } from "./sessionIo.js";

export interface QueuedTurn { id: string; content: PromptContent[] }
export interface ActiveSession {
  port: import("../omp/port.js").OmpSessionPort; record: TopicSessionRecord; cwd: string;
  queue: QueuedTurn[]; streaming: boolean; currentTurnId?: string;
}
interface TurnContext {
  sessions: SessionRepository; lifecycles: SessionLifecycles<OmpState>; executeHostTool: HostToolExecutor | undefined;
  closing(): boolean; current(session: ActiveSession): boolean; remove(id: string): void;
  emit(event: string, payload: unknown): boolean; dispatch(session: ActiveSession, turn: QueuedTurn): void;
  syncMirror(sessionId: string, cwd: string): Promise<void>;
}

function updateIdentity(session: ActiveSession, state: OmpState, context: TurnContext): void {
  if (!hasSessionIdentity(state)) throw new Error("Agent turn completed without a resumable session identity");
  if (state.sessionId === session.record.sessionId && state.sessionFile === session.record.sessionFile) return;
  context.sessions.updateIdentity(session.record.id, state.sessionId, state.sessionFile);
  session.record = { ...session.record, sessionId: state.sessionId, sessionFile: state.sessionFile };
  context.emit("sessionIdentityChanged", { sessionId: session.record.id });
}

async function handleTurnFailure(session: ActiveSession, context: TurnContext, error: unknown): Promise<void> {
  session.queue.length = 0;
  if (context.closing() || context.lifecycles.isStopping(session.record.id)) throw error;
  context.remove(session.record.id);
  await session.port.close().catch(() => undefined);
  const slot = context.lifecycles.get(session.record.id);
  if (slot) context.lifecycles.markInactive(slot);
  context.sessions.updateState(session.record.id, "failed", null, error instanceof Error ? error.message : String(error));
  context.emit("responseError", { sessionId: session.record.id, error });
  context.emit("sessionClosed", { sessionId: session.record.id });
  throw error;
}

function continueQueue(session: ActiveSession, context: TurnContext): void {
  if (!context.current(session) || context.lifecycles.isStopping(session.record.id) || context.closing()) return;
  const next = session.queue.shift();
  if (next) { context.dispatch(session, next); return; }
  context.sessions.updateState(session.record.id, "idle", session.record.childPid);
  const slot = context.lifecycles.get(session.record.id);
  if (slot) context.lifecycles.markIdle(slot);
}

export async function runSessionTurn(session: ActiveSession, turn: QueuedTurn, context: TurnContext): Promise<void> {
  if (context.closing()) throw new Error("Session controller is shutting down");
  session.streaming = true; session.currentTurnId = turn.id; context.lifecycles.markRunning(session.record.id);
  context.sessions.updateState(session.record.id, "running", session.record.childPid);
  try {
    const result = await session.port.prompt(turn.content);
    if (context.closing()) return;
    await sendSessionAttachments(context.executeHostTool, session.record, session.cwd, result);
    const state = await session.port.getState();
    if (context.closing()) return;
    updateIdentity(session, state, context);
    const text = resultText(result) ?? await latestAssistantTextAcrossPages((cursor) => session.port.getMessagesPage(cursor));
    if (!context.closing()) context.emit("response", { sessionId: session.record.id, text });
  } catch (error) {
    await handleTurnFailure(session, context, error);
  } finally {
    session.streaming = false; delete session.currentTurnId;
    continueQueue(session, context);
    await context.syncMirror(session.record.id, session.cwd);
  }
}
