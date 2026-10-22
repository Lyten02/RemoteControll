import type { SessionForkService } from "./sessionFork.js";
import type { InboxTaskRecord } from "../persistence/taskInbox.js";
import type { SessionRepository, TopicSessionRecord } from "../persistence/sessions.js";

export function createTaskForkHandler(forks: SessionForkService, snapshotRoot: string,
  sessionRows: SessionRepository) {
  return async (task: InboxTaskRecord, source: TopicSessionRecord,
    onPrepared: (row: TopicSessionRecord) => Promise<void>): Promise<TopicSessionRecord> => {
    const result = await forks.fork({ forkId: task.id, sourceLogicalSessionId: source.id,
      sourceOmpSessionId: source.sessionId!, sourceSessionFile: source.sessionFile!,
      destinationDirectory: snapshotRoot, title: task.title,
      ...(task.sourceMessageId === null ? {} : { sourceTelegramMessageId: task.sourceMessageId }) },
    async (created) => {
      const row = sessionRows.find(created.logicalSessionId);
      if (!row) throw new Error("Fork session was not persisted");
      await onPrepared(row);
    });
    const row = sessionRows.find(result.logicalSessionId);
    if (!row) throw new Error("Fork session was not persisted");
    return row;
  };
}
