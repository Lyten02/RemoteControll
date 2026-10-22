import { randomUUID } from "node:crypto";
import type { Context } from "grammy";
import { parseTasks } from "../application/taskParser.js";
import type { TopicSessionRecord } from "../persistence/sessions.js";
import type { InboxTaskRecord, TaskBatchRecord, TaskInboxRepository } from "../persistence/taskInbox.js";

const taskId = (): string => randomUUID().replaceAll("-", "").slice(0, 12);

export const pendingParseKey = (context: Context): string =>
  `${context.chat?.id}:${context.message?.message_thread_id ?? "general"}:${context.from?.id}`;

export function parseTaskBatch(input: string, paragraphs: boolean, source: {
  chatId: string; threadId: number | null; messageId: number;
}): { batch: TaskBatchRecord; tasks: InboxTaskRecord[] } | undefined {
  const parsed = parseTasks(input, { paragraphs });
  if (!parsed.length) return undefined;
  const batchId = taskId(); const now = Date.now();
  const tasks = parsed.map((item, position): InboxTaskRecord => ({
    id: taskId(), sourceChatId: source.chatId, sourceThreadId: source.threadId, sourceMessageId: source.messageId,
    batchId, projectId: null, targetSessionId: null, parentTaskId: null, title: item.title, body: item.body,
    route: "unassigned", status: "inbox", position, priority: 0, createdAt: now, updatedAt: now,
    startedAt: null, finishedAt: null, lastError: null,
  }));
  return { batch: { id: batchId, sourceChatId: source.chatId, sourceThreadId: source.threadId,
    sourceMessageId: source.messageId, createdAt: now }, tasks };
}
export function loadTaskBatch(repository: TaskInboxRepository, batchId: string): InboxTaskRecord[] {
  const tasks: InboxTaskRecord[] = [];
  for (let offset = 0; ; offset += 100) {
    const page = repository.listTasks({ batchId, limit: 100, offset });
    tasks.push(...page); if (page.length < 100) return tasks;
  }
}


export function createForkInboxTask(chatId: string, threadId: number, messageId: number | null,
  source: TopicSessionRecord): InboxTaskRecord {
  const now = Date.now();
  return {
    id: taskId(), sourceChatId: chatId, sourceThreadId: threadId, sourceMessageId: messageId,
    batchId: null, projectId: source.projectId, targetSessionId: null, parentTaskId: null,
    title: `Fork · ${source.title}`, body: "Продолжить работу в ветке.", route: "unassigned", status: "inbox",
    position: 0, priority: 0, createdAt: now, updatedAt: now, startedAt: null, finishedAt: null, lastError: null,
  };
}
