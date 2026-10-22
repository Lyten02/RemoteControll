import type Database from "better-sqlite3";
import { assignAndEnqueue, assignBatchAndEnqueue, reopen } from "./taskInboxAtomic.js";
export type TaskStatus = "inbox" | "queued" | "running" | "completed" | "failed" | "cancelled";
export type TaskRoute = "unassigned" | "general_context" | "current_topic" | "new_topic" | "fork";
export const TASK_INTERRUPTION_ERROR = "Interrupted by daemon restart";
export interface TaskBatchRecord {
  id: string; sourceChatId: string; sourceThreadId: number | null;
  sourceMessageId: number | null; createdAt: number;
}
export interface InboxTaskRecord {
  id: string; sourceChatId: string; sourceThreadId: number | null; sourceMessageId: number | null;
  batchId: string | null; projectId: string | null; targetSessionId: string | null;
  parentTaskId: string | null; title: string; body: string; route: TaskRoute; status: TaskStatus;
  position: number; priority: number; createdAt: number; updatedAt: number;
  startedAt: number | null; finishedAt: number | null; lastError: string | null;
}
export interface TaskFilter {
  statuses?: readonly TaskStatus[]; routes?: readonly TaskRoute[]; projectId?: string;
  batchId?: string; sourceChatId?: string; limit: number; offset: number;
}
export interface TaskAssignment {
  projectId: string | null; route: TaskRoute; targetSessionId: string | null;
  parentTaskId?: string | null;
}
const taskColumns = `id, source_chat_id AS sourceChatId, source_thread_id AS sourceThreadId, source_message_id AS sourceMessageId, batch_id AS batchId, project_id AS projectId, target_session_id AS targetSessionId, parent_task_id AS parentTaskId, title, body, route, status, position, priority, created_at AS createdAt, updated_at AS updatedAt, started_at AS startedAt, finished_at AS finishedAt, last_error AS lastError`;
const batchColumns = `id, source_chat_id AS sourceChatId, source_thread_id AS sourceThreadId, source_message_id AS sourceMessageId, created_at AS createdAt`;
const insertBatchSql = `INSERT INTO task_batches (id,source_chat_id,source_thread_id,source_message_id,created_at) VALUES (@id,@sourceChatId,@sourceThreadId,@sourceMessageId,@createdAt)`;
const insertTaskSql = `INSERT INTO inbox_tasks (id,source_chat_id,source_thread_id,source_message_id,batch_id,project_id,target_session_id,parent_task_id,title,body,route,status,position,priority,created_at,updated_at,started_at,finished_at,last_error) VALUES (@id,@sourceChatId,@sourceThreadId,@sourceMessageId,@batchId,@projectId,@targetSessionId,@parentTaskId,@title,@body,@route,@status,@position,@priority,@createdAt,@updatedAt,@startedAt,@finishedAt,@lastError)`;
export class TaskInboxRepository {
  constructor(private readonly db: Database.Database) {}
  createBatch(batch: TaskBatchRecord, tasks: readonly InboxTaskRecord[]): void {
    this.db.transaction(() => {
      this.db.prepare(insertBatchSql).run(batch);
      for (const task of tasks) {
        if (task.batchId !== batch.id) throw new Error(`Task ${task.id} does not belong to batch ${batch.id}`);
        this.db.prepare(insertTaskSql).run(task);
      }
    })();
  }
  createTask(task: InboxTaskRecord): void {
    this.db.prepare(insertTaskSql).run(task);
  }
  findBatch(id: string): TaskBatchRecord | undefined {
    return this.db.prepare(`SELECT ${batchColumns} FROM task_batches WHERE id = ?`)
      .get(id) as TaskBatchRecord | undefined;
  }
  find(id: string): InboxTaskRecord | undefined {
    return this.db.prepare(`SELECT ${taskColumns} FROM inbox_tasks WHERE id = ?`)
      .get(id) as InboxTaskRecord | undefined;
  }
  list(filter: TaskFilter): InboxTaskRecord[] {
    const clauses: string[] = [];
    const parameters: unknown[] = [];
    if (filter.statuses !== undefined) {
      if (filter.statuses.length === 0) return [];
      clauses.push(`status IN (${filter.statuses.map(() => "?").join(",")})`);
      parameters.push(...filter.statuses);
    }
    if (filter.routes !== undefined) {
      if (filter.routes.length === 0) return [];
      clauses.push(`route IN (${filter.routes.map(() => "?").join(",")})`);
      parameters.push(...filter.routes);
    }
    for (const [column, value] of [
      ["project_id", filter.projectId], ["batch_id", filter.batchId],
      ["source_chat_id", filter.sourceChatId],
    ] as const) {
      if (value !== undefined) {
        clauses.push(`${column} = ?`);
        parameters.push(value);
      }
    }
    const where = clauses.length === 0 ? "" : `WHERE ${clauses.join(" AND ")}`;
    parameters.push(filter.limit, filter.offset);
    return this.db.prepare(`SELECT ${taskColumns} FROM inbox_tasks ${where}
      ORDER BY priority DESC, position ASC, created_at ASC, id ASC LIMIT ? OFFSET ?`)
      .all(...parameters) as InboxTaskRecord[];
  }
  listTasks(filter: TaskFilter): InboxTaskRecord[] { return this.list(filter); }
  assign(id: string, assignment: TaskAssignment, now: number): void {
    if (assignment.route === "unassigned" && assignment.targetSessionId !== null) {
      throw new Error("An unassigned task cannot target a session");
    }
    const result = this.db.prepare(`UPDATE inbox_tasks SET project_id=@projectId, route=@route,
      target_session_id=@targetSessionId,
      parent_task_id=COALESCE(@parentTaskId, parent_task_id), updated_at=@now
      WHERE id=@id AND status IN ('inbox','failed')`).run({
      id, ...assignment, parentTaskId: assignment.parentTaskId ?? null, now,
    });
    this.expectChanged(result.changes, id, "assign");
  }
  enqueue(id: string, now: number): void {
    const result = this.db.prepare(`UPDATE inbox_tasks SET status='queued', updated_at=?,
      started_at=NULL, finished_at=NULL, last_error=NULL
      WHERE id=? AND status='inbox' AND project_id IS NOT NULL AND route != 'unassigned'`)
      .run(now, id);
    this.expectChanged(result.changes, id, "enqueue");
  }
  assignAndEnqueue(id: string, assignment: TaskAssignment, now: number): void { assignAndEnqueue(this.db, id, assignment, now); }
  assignBatchAndEnqueue(batchId: string, assignment: TaskAssignment, now: number): number {
    return assignBatchAndEnqueue(this.db, batchId, assignment, now); }
  reopen(id: string, now: number): void { reopen(this.db, id, now); }
  start(id: string, now: number): void {
    const result = this.db.prepare(`UPDATE inbox_tasks SET status='running', started_at=?,
      finished_at=NULL, last_error=NULL, updated_at=? WHERE id=? AND status='queued'`)
      .run(now, now, id);
    this.expectChanged(result.changes, id, "start");
  }
  complete(id: string, now: number): void {
    this.finish(id, "completed", null, now);
  }
  fail(id: string, error: string, now: number): void {
    if (error.length === 0) throw new Error("Task failure requires an error");
    this.finish(id, "failed", error, now);
  }
  retry(id: string, now: number): void {
    const result = this.db.prepare(`UPDATE inbox_tasks SET status='queued', started_at=NULL,
      finished_at=NULL, last_error=NULL, updated_at=? WHERE id=? AND status='failed'
      AND project_id IS NOT NULL AND route != 'unassigned'`).run(now, id);
    this.expectChanged(result.changes, id, "retry");
  }
  cancel(id: string, now: number): void {
    const result = this.db.prepare(`UPDATE inbox_tasks SET status='cancelled', finished_at=?,
      updated_at=? WHERE id=? AND status IN ('inbox','queued','running','failed')`)
      .run(now, now, id);
    this.expectChanged(result.changes, id, "cancel");
  }
  reorder(id: string, position: number, priority: number, now: number): void {
    if (!Number.isInteger(position) || position < 0 || !Number.isInteger(priority)) {
      throw new Error("Task position and priority must be integers, with a non-negative position");
    }
    const result = this.db.prepare(`UPDATE inbox_tasks SET position=?, priority=?, updated_at=?
      WHERE id=? AND status IN ('inbox','queued')`).run(position, priority, now, id);
    this.expectChanged(result.changes, id, "reorder");
  }
  recoverInterrupted(now: number): number {
    return this.db.prepare(`UPDATE inbox_tasks SET status='failed', finished_at=?, updated_at=?,
      last_error=? WHERE status='running'`).run(now, now, TASK_INTERRUPTION_ERROR).changes;
  }
  private finish(id: string, status: "completed" | "failed", error: string | null, now: number): void {
    const result = this.db.prepare(`UPDATE inbox_tasks SET status=?, finished_at=?, last_error=?,
      updated_at=? WHERE id=? AND status='running'`).run(status, now, error, now, id);
    this.expectChanged(result.changes, id, status);
  }
  private expectChanged(changes: number, id: string, action: string): void {
    if (changes !== 1) throw new Error(`Cannot ${action} task ${id} from its current state`);
  }
}
