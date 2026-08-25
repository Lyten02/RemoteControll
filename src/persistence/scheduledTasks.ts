import type Database from "better-sqlite3";

export type ScheduleKind = "once" | "daily" | "weekly" | "monthly";
export interface ScheduleSpec { kind: ScheduleKind; localTime: string; date?: string; weekdays?: number[]; day?: number }
export interface ScheduledTaskRecord {
  id: string; name: string; schedule: ScheduleSpec; timezone: string; titleTemplate: string;
  enabled: boolean; catchUp: boolean; nextRunAt: number | null; createdAt: number; updatedAt: number;
}
export interface ScheduledTaskTarget { taskId: string; projectId: string; prompt: string }
export interface ScheduledRunClaim { task: ScheduledTaskRecord; targets: ScheduledTaskTarget[]; dueAt: number }

const taskColumns = `id, name, schedule_json AS scheduleJson, timezone, title_template AS titleTemplate,
 enabled, catch_up AS catchUp, next_run_at AS nextRunAt, created_at AS createdAt, updated_at AS updatedAt`;
type TaskRow = Omit<ScheduledTaskRecord, "schedule" | "enabled" | "catchUp"> & {
  scheduleJson: string; enabled: number; catchUp: number;
};
const mapTask = ({ scheduleJson, enabled, catchUp, ...row }: TaskRow): ScheduledTaskRecord => ({
  ...row, schedule: JSON.parse(scheduleJson) as ScheduleSpec, enabled: Boolean(enabled), catchUp: Boolean(catchUp),
});

export class ScheduledTaskRepository {
  constructor(private readonly db: Database.Database) {}
  create(task: ScheduledTaskRecord, targets: ScheduledTaskTarget[]): void {
    this.db.transaction(() => {
      this.db.prepare(`INSERT INTO scheduled_tasks (id,name,schedule_json,timezone,title_template,enabled,catch_up,next_run_at,created_at,updated_at)
        VALUES (@id,@name,@scheduleJson,@timezone,@titleTemplate,@enabled,@catchUp,@nextRunAt,@createdAt,@updatedAt)`).run({
        ...task, scheduleJson: JSON.stringify(task.schedule), enabled: Number(task.enabled), catchUp: Number(task.catchUp) });
      const insert = this.db.prepare("INSERT INTO scheduled_task_targets (task_id,project_id,prompt) VALUES (@taskId,@projectId,@prompt)");
      for (const target of targets) insert.run(target);
    })();
  }
  update(task: ScheduledTaskRecord, targets: ScheduledTaskTarget[]): void {
    this.db.transaction(() => {
      this.db.prepare(`UPDATE scheduled_tasks SET name=@name,schedule_json=@scheduleJson,timezone=@timezone,
        title_template=@titleTemplate,enabled=@enabled,catch_up=@catchUp,next_run_at=@nextRunAt,updated_at=@updatedAt WHERE id=@id`).run({
        ...task, scheduleJson: JSON.stringify(task.schedule), enabled: Number(task.enabled), catchUp: Number(task.catchUp) });
      this.db.prepare("DELETE FROM scheduled_task_targets WHERE task_id = ?").run(task.id);
      const insert = this.db.prepare("INSERT INTO scheduled_task_targets (task_id,project_id,prompt) VALUES (@taskId,@projectId,@prompt)");
      for (const target of targets) insert.run(target);
    })();
  }
  find(id: string): ScheduledTaskRecord | undefined {
    const row = this.db.prepare(`SELECT ${taskColumns} FROM scheduled_tasks WHERE id = ?`).get(id) as TaskRow | undefined;
    return row ? mapTask(row) : undefined;
  }
  list(): ScheduledTaskRecord[] {
    return (this.db.prepare(`SELECT ${taskColumns} FROM scheduled_tasks ORDER BY updated_at DESC`).all() as TaskRow[]).map(mapTask);
  }
  targets(taskId: string): ScheduledTaskTarget[] {
    return this.db.prepare("SELECT task_id AS taskId, project_id AS projectId, prompt FROM scheduled_task_targets WHERE task_id = ? ORDER BY project_id")
      .all(taskId) as ScheduledTaskTarget[];
  }
  remove(id: string): void { this.db.prepare("DELETE FROM scheduled_tasks WHERE id = ?").run(id); }
  setEnabled(id: string, enabled: boolean, nextRunAt: number | null, at: number): void {
    this.db.prepare("UPDATE scheduled_tasks SET enabled=?, next_run_at=?, updated_at=? WHERE id=?").run(Number(enabled), nextRunAt, at, id);
  }
  claimDue(now: number, plan: (task: ScheduledTaskRecord, dueAt: number, now: number) =>
    { dueAt: number; nextRunAt: number | null }): ScheduledRunClaim | undefined {
    return this.db.transaction(() => {
      const row = this.db.prepare(`SELECT ${taskColumns} FROM scheduled_tasks WHERE enabled=1 AND next_run_at<=? ORDER BY next_run_at LIMIT 1`).get(now) as TaskRow | undefined;
      if (!row || row.nextRunAt === null) return undefined;
      const task = mapTask(row); const dueAt = row.nextRunAt; const planned = plan(task, dueAt, now);
      const changed = this.db.prepare("UPDATE scheduled_tasks SET enabled=?, next_run_at=?, updated_at=? WHERE id=? AND next_run_at=?")
        .run(Number(planned.nextRunAt !== null), planned.nextRunAt, now, task.id, dueAt);
      if (changed.changes !== 1) return undefined;
      return { task: { ...task, enabled: planned.nextRunAt !== null, nextRunAt: planned.nextRunAt },
        targets: this.targets(task.id), dueAt: planned.dueAt };
    })();
  }
  normalizeDueAtStartup(now: number, normalize: (task: ScheduledTaskRecord, now: number) => number | null): number {
    return this.db.transaction(() => {
      const rows = this.db.prepare(`SELECT ${taskColumns} FROM scheduled_tasks
        WHERE enabled=1 AND next_run_at<=?`).all(now) as TaskRow[];
      const update = this.db.prepare("UPDATE scheduled_tasks SET enabled=?, next_run_at=?, updated_at=? WHERE id=?");
      for (const row of rows) { const task = mapTask(row); const nextRunAt = normalize(task, now);
        update.run(Number(nextRunAt !== null), nextRunAt, now, task.id); }
      return rows.length;
    })();
  }
  nextDueAt(): number | undefined {
    return (this.db.prepare("SELECT MIN(next_run_at) AS value FROM scheduled_tasks WHERE enabled=1").get() as { value: number | null }).value ?? undefined;
  }
  recordResult(taskId: string, projectId: string, dueAt: number, status: "completed" | "failed", topicSessionId: string | null, error: string | null): void {
    this.db.prepare(`INSERT INTO scheduled_task_runs (task_id,project_id,due_at,status,topic_session_id,error,finished_at)
      VALUES (?,?,?,?,?,?,?) ON CONFLICT(task_id,project_id,due_at) DO UPDATE SET status=excluded.status,
      topic_session_id=excluded.topic_session_id,error=excluded.error,finished_at=excluded.finished_at`)
      .run(taskId, projectId, dueAt, status, topicSessionId, error, Date.now());
  }
  previousTopicSessionIds(taskId: string, projectId: string): string[] {
    return (this.db.prepare(`SELECT topic_session_id AS topicSessionId FROM scheduled_task_runs
      WHERE task_id=? AND project_id=? AND status IN ('completed','failed') AND topic_session_id IS NOT NULL
      ORDER BY finished_at DESC`).all(taskId, projectId) as Array<{ topicSessionId: string }>)
      .map(({ topicSessionId }) => topicSessionId);
  }
}
