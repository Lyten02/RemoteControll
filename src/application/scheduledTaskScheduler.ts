import type { ScheduledTaskRepository } from "../persistence/scheduledTasks.js";
import type { ScheduledTaskService } from "./scheduledTaskService.js";
import { isSameLocalDate, latestScheduledAt, nextScheduledAt } from "./scheduleTime.js";

const MAX_DELAY = 60_000;
export class ScheduledTaskScheduler {
  private timer: NodeJS.Timeout | undefined; private running = false; private stopping = false;
  private readonly active = new Set<Promise<void>>();
  constructor(private readonly repository: ScheduledTaskRepository, private readonly service: ScheduledTaskService,
    private readonly onError: (error: unknown) => void = () => undefined, private readonly now: () => number = Date.now) {
    service.onChanged(() => this.wake());
  }
  start(): void {
    if (this.running) return; const now = this.now();
    this.repository.normalizeDueAtStartup(now, (task, at) => {
      if (!task.catchUp) return nextScheduledAt(task.schedule, task.timezone, at);
      const latest = latestScheduledAt(task.schedule, task.timezone, at);
      return latest !== null && isSameLocalDate(latest, at, task.timezone)
        ? latest : nextScheduledAt(task.schedule, task.timezone, at);
    });
    this.running = true; this.stopping = false; this.wake();
  }
  wake(): void {
    if (!this.running || this.stopping) return; if (this.timer) clearTimeout(this.timer);
    const due = this.repository.nextDueAt(); const delay = due === undefined ? MAX_DELAY : Math.max(0, Math.min(MAX_DELAY, due - this.now()));
    this.timer = setTimeout(() => this.tick(), delay); this.timer.unref?.();
  }
  private tick(): void {
    this.timer = undefined; if (this.stopping) return;
    try {
      let claim;
      while ((claim = this.repository.claimDue(this.now(), (task, dueAt, at) => ({
        dueAt, nextRunAt: nextScheduledAt(task.schedule, task.timezone, at),
      })))) {
        const execution = this.service.execute(claim).catch(this.onError).finally(() => this.active.delete(execution));
        this.active.add(execution);
      }
    } catch (error) { this.onError(error); }
    this.wake();
  }
  async stop(): Promise<void> {
    this.stopping = true; this.running = false; if (this.timer) clearTimeout(this.timer); this.timer = undefined;
    await Promise.allSettled([...this.active]);
  }
}
