import type Database from "better-sqlite3";
import type { TaskAssignment, TaskStatus } from "./taskInbox.js";

function update(db: Database.Database, id: string, assignment: TaskAssignment, now: number): void {
  const result = db.prepare(`UPDATE inbox_tasks SET project_id=@projectId, route=@route,
    target_session_id=@targetSessionId, parent_task_id=COALESCE(@parentTaskId,parent_task_id),
    status='queued', started_at=NULL, finished_at=NULL, last_error=NULL, updated_at=@now
    WHERE id=@id AND status='inbox'`).run({ id, ...assignment,
      parentTaskId: assignment.parentTaskId ?? null, now });
  if (result.changes !== 1) throw new Error(`Cannot route task ${id} from its current state`);
}

export function assignAndEnqueue(db: Database.Database, id: string,
  assignment: TaskAssignment, now: number): void {
  db.transaction(() => update(db, id, assignment, now))();
}

export function assignBatchAndEnqueue(db: Database.Database, batchId: string,
  assignment: TaskAssignment, now: number): number {
  return db.transaction(() => {
    const rows = db.prepare("SELECT id,status FROM inbox_tasks WHERE batch_id=?").all(batchId) as Array<{ id: string; status: TaskStatus }>;
    if (rows.length === 0 || rows.some((row) => row.status !== "inbox"))
      throw new Error(`Cannot route batch ${batchId} from its current state`);
    for (const row of rows) update(db, row.id, assignment, now);
    return rows.length;
  })();
}

export function reopen(db: Database.Database, id: string, now: number): void {
  const result = db.prepare(`UPDATE inbox_tasks SET status='inbox', route='unassigned',
    target_session_id=NULL, started_at=NULL, finished_at=NULL, last_error=NULL, updated_at=?
    WHERE id=? AND status='failed'`).run(now, id);
  if (result.changes !== 1) throw new Error(`Cannot reopen task ${id} from its current state`);
}
