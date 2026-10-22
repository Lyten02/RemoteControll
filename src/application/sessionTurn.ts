import { hasSessionIdentity, type OmpContextUsage, type OmpSessionStats, type OmpState,
  type OmpTokenUsage } from "../omp/port.js";
import type { PromptContent } from "../omp/rpcTypes.js";
import { latestAssistantOutcomeAcrossPages } from "../omp/assistantText.js";
import type { SessionRepository, TopicSessionRecord } from "../persistence/sessions.js";
import type { SessionLifecycles } from "./sessionLifecycle.js";
import { resultText, sendSessionAttachments, type HostToolExecutor } from "./sessionIo.js";

export interface QueuedTurn { id: string; content: PromptContent[] }
export interface TurnStatistics {
  elapsedMs: number; contextUsage?: OmpContextUsage; tokens?: OmpTokenUsage;
  toolCalls?: number; premiumRequests?: number; cost?: number; tokensPerSecond?: number;
}
export type TurnFailureKind = "cancelled" | "inactivity_timeout" | "rpc_transport" |
  "child_exit" | "prompt_or_transport_unknown";

export function classifyTurnFailure(error: unknown): TurnFailureKind {
  const name = error instanceof Error ? error.name.toLocaleLowerCase() : "";
  const message = (error instanceof Error ? error.message : String(error)).toLocaleLowerCase();
  if (name.includes("abort") || /\babort(ed)?\b|отмен/.test(message)) return "cancelled";
  if (message.includes("inactivity") || message.includes("неактив") ||
    message.includes("stopped producing events")) return "inactivity_timeout";
  if (/child process.*exit|process exited|omp exited/.test(message)) return "child_exit";
  if (/rpc.*(closed|disconnect|transport|eof)|broken pipe|econnreset/.test(message)) return "rpc_transport";
  return "prompt_or_transport_unknown";
}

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

async function handleTurnFailure(session: ActiveSession, turn: QueuedTurn, context: TurnContext,
  error: unknown): Promise<void> {
  const droppedQueueIds = session.queue.map((item) => item.id);
  session.queue.length = 0;
  if (context.closing() || context.lifecycles.isStopping(session.record.id)) throw error;
  context.remove(session.record.id);
  await session.port.close().catch(() => undefined);
  const slot = context.lifecycles.get(session.record.id);
  if (slot) context.lifecycles.markInactive(slot);
  context.sessions.updateState(session.record.id, "failed", null, error instanceof Error ? error.message : String(error));
  context.emit("responseError", { sessionId: session.record.id, ...(turn.id ? { turnId: turn.id } : {}),
    droppedQueueIds, failureKind: classifyTurnFailure(error), error });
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
async function sessionStats(session: ActiveSession): Promise<OmpSessionStats | undefined> {
  return session.port.getSessionStats?.().catch(() => undefined);
}

function delta(current: number, previous: number): number {
  return Math.max(0, current - previous);
}

function statistics(elapsedMs: number, before: OmpSessionStats | undefined, after: OmpSessionStats | undefined,
  state: OmpState): TurnStatistics {
  const contextUsage = state.contextUsage ?? after?.contextUsage;
  const comparable = before !== undefined && after !== undefined && before.sessionId === after.sessionId;
  const tokens = comparable ? {
    input: delta(after.tokens.input, before.tokens.input),
    output: delta(after.tokens.output, before.tokens.output),
    reasoning: delta(after.tokens.reasoning, before.tokens.reasoning),
    cacheRead: delta(after.tokens.cacheRead, before.tokens.cacheRead),
    cacheWrite: delta(after.tokens.cacheWrite, before.tokens.cacheWrite),
    total: delta(after.tokens.total, before.tokens.total),
  } : undefined;
  const tokensPerSecond = typeof state.tokensPerSecond === "number" && Number.isFinite(state.tokensPerSecond) &&
    state.tokensPerSecond >= 0 ? state.tokensPerSecond : undefined;
  return {
    elapsedMs: Math.max(0, elapsedMs),
    ...(contextUsage ? { contextUsage } : {}),
    ...(tokens ? { tokens } : {}),
    ...(comparable ? {
      toolCalls: delta(after.toolCalls, before.toolCalls),
      premiumRequests: delta(after.premiumRequests, before.premiumRequests),
      cost: delta(after.cost, before.cost),
    } : {}),
    ...(tokensPerSecond === undefined ? {} : { tokensPerSecond }),
  };
}


export async function runSessionTurn(session: ActiveSession, turn: QueuedTurn, context: TurnContext): Promise<void> {
  if (context.closing()) throw new Error("Session controller is shutting down");
  session.streaming = true; session.currentTurnId = turn.id; context.lifecycles.markRunning(session.record.id);
  context.sessions.updateState(session.record.id, "running", session.record.childPid);
  context.emit("turnStarted", { sessionId: session.record.id, ...(turn.id ? { turnId: turn.id } : {}) });
  const startedAt = performance.now();
  try {
    const statsBefore = await sessionStats(session);
    const result = await session.port.prompt(turn.content);
    const elapsedMs = performance.now() - startedAt;
    if (context.closing()) return;
    const attachmentError = await sendSessionAttachments(context.executeHostTool, session.record, session.cwd, result)
      .then(() => undefined, (error: unknown) => error);
    const [state, statsAfter] = await Promise.all([session.port.getState(), sessionStats(session)]);
    if (context.closing()) return;
    updateIdentity(session, state, context);
    const directText = resultText(result);
    const outcome = directText
      ? { text: directText }
      : await latestAssistantOutcomeAcrossPages((cursor) => session.port.getMessagesPage(cursor));
    if (!context.closing()) {
      const response = "error" in outcome
        ? { sessionId: session.record.id, ...(turn.id ? { turnId: turn.id } : {}), ...outcome }
        : { sessionId: session.record.id, ...(turn.id ? { turnId: turn.id } : {}), ...outcome,
          statistics: statistics(elapsedMs, statsBefore, statsAfter, state) };
      context.emit("response", response);
      if (attachmentError !== undefined)
        context.emit("attachmentDeliveryError", { sessionId: session.record.id, turnId: turn.id,
          error: attachmentError });
    }
  } catch (error) {
    await handleTurnFailure(session, turn, context, error);
  } finally {
    session.streaming = false; delete session.currentTurnId;
    continueQueue(session, context);
    await context.syncMirror(session.record.id, session.cwd);
  }
}
