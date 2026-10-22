import { homedir } from "node:os";
import { mkdir, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import type { AppConfig } from "../config/schema.js";
import type { ProjectRepository } from "../persistence/projects.js";
import type { SessionRepository } from "../persistence/sessions.js";
import { resolveAllowedExistingDirectory } from "../security/pathPolicy.js";
import type { TopicFactory } from "../telegram/commandService.js";
import type { SessionController } from "./sessionController.js";
import { SessionForkService, type ForkSessionCreation } from "./sessionFork.js";

export async function createForkTopic(topics: TopicFactory, title: string): Promise<{ threadId: number }> {
  const threadId = await topics.create(title, "empty");
  try {
    await topics.controls(threadId);
    return { threadId };
  } catch (error) {
    const primary = error instanceof Error ? error : new Error(String(error));
    try { await topics.delete(threadId); }
    catch (cleanupError) {
      Object.defineProperty(primary, "rollbackErrors", {
        value: [cleanupError instanceof Error ? cleanupError : new Error(String(cleanupError))],
        enumerable: false,
      });
    }
    throw primary;
  }
}
function forkSessionRow(config: AppConfig, sessionRows: SessionRepository, context: ForkSessionCreation) {
  const now = Date.now();
  const parent = sessionRows.find(context.parentSessionId);
  return { id: `${context.chatId}:${context.threadId}`, chatId: context.chatId,
    threadId: context.threadId, channelKind: "topic" as const, projectId: context.projectId,
    sessionId: context.sourceOmpSessionId, sessionFile: context.snapshotPath, title: context.title,
    state: "resumable" as const, provider: parent?.provider ?? null,
    model: parent?.model ?? config.defaultModel ?? null,
    thinking: parent?.thinking ?? config.defaultThinking,
    agentRole: parent?.agentRole ?? ("default" as const),
    maxTime: parent?.maxTime ?? config.defaultMaxTime,
    childPid: null, createdAt: now, processStartedAt: null, processSessionIdentity: null,
    processExecutable: null, daemonInstanceId: null, lastActivity: now, lastError: null };
}

export async function createSessionForkRuntime(config: AppConfig, sessionRows: SessionRepository,
  projects: ProjectRepository, sessions: SessionController, topics: TopicFactory):
  Promise<{ service: SessionForkService; snapshotRoot: string }> {
  const root = join(config.dataDir, "forks");
  await mkdir(root, { recursive: true });
  const snapshotRoot = await realpath(root);
  const ompSessionRoot = resolve(homedir(), ".omp", "agent", "sessions");
  const service = new SessionForkService({
    snapshotRoot,
    getSource: (logicalSessionId) => {
      const row = sessionRows.find(logicalSessionId);
      if (!row?.sessionId || !row.sessionFile) return undefined;
      const activeTurnId = sessions.activeTurnId(row.id);
      return { logicalSessionId: row.id, ompSessionId: row.sessionId, sessionFile: row.sessionFile,
        projectId: row.projectId, chatId: row.chatId, state: row.state,
        ...(activeTurnId ? { activeTurnId } : {}) };
    },
    reserveSource: (logicalSessionId) => Promise.resolve(sessions.reserveForFork(logicalSessionId)),
    isAllowedSourcePath: (candidate) => {
      const path = relative(ompSessionRoot, candidate);
      return path === "" || (!path.startsWith("..") && !isAbsolute(path));
    },
    createTopic: (context) => createForkTopic(topics, context.title),
    deleteTopic: (_chatId, threadId) => topics.delete(threadId),
    createSession: (context) => {
      const row = forkSessionRow(config, sessionRows, context);
      sessionRows.create(row); return Promise.resolve({ logicalSessionId: row.id });
    },
    stopSession: async (logicalSessionId) => {
      if (sessions.isActive(logicalSessionId)) await sessions.stop(logicalSessionId);
    },
    deleteSession: (logicalSessionId) => {
      if (!sessionRows.delete(logicalSessionId)) throw new Error("Fork session row could not be removed");
      return Promise.resolve();
    },
    resumeSession: async (logicalSessionId, snapshotPath) => {
      const row = sessionRows.find(logicalSessionId);
      if (!row) throw new Error("Fork session disappeared before resume");
      const project = projects.find(row.projectId); if (!project) throw new Error("Fork project not found");
      const cwd = await resolveAllowedExistingDirectory(project.canonicalPath, config.workspaceRoots);
      const state = await sessions.resumeExisting(row, { cwd, resumeFile: snapshotPath,
        thinking: row.thinking, maxTimeMs: row.maxTime, ...(row.agentRole ? { agentRole: row.agentRole } : {}),
        ...(row.provider ? { provider: row.provider } : {}), ...(row.model ? { model: row.model } : {}),
        ...(config.ompProfile ? { profile: config.ompProfile } : {}) });
      if (!state.sessionFile) throw new Error("Fork resume returned no session file");
      return { sessionFile: state.sessionFile };
    },
    saveProvenance: (row) => sessionRows.recordFork(row),
    deleteProvenance: (forkId) => sessionRows.deleteFork(forkId),
  });
  return { service, snapshotRoot };
}
