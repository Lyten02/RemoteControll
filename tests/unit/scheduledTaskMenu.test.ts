import Database from "better-sqlite3";
import { migrate } from "../../src/persistence/migrations.js";
import { ProjectRepository } from "../../src/persistence/projects.js";
import { ScheduledTaskRepository } from "../../src/persistence/scheduledTasks.js";
import { ScheduledTaskService } from "../../src/application/scheduledTaskService.js";
import { ScheduledTaskRouter } from "../../src/telegram/scheduledTaskRouter.js";

function harness(provided?: ConstructorParameters<typeof ScheduledTaskRouter>[0]) {
  const exact = new Map<string, (context: never) => Promise<unknown>>();
  const patterns: Array<[RegExp, (context: never) => Promise<unknown>]> = [];
  let textHandler!: (context: never, next: () => Promise<void>) => Promise<void>;
  const bot = { callbackQuery: (trigger: string | RegExp, handler: (context: never) => Promise<unknown>) => {
    if (typeof trigger === "string") exact.set(trigger, handler); else patterns.push([trigger, handler]);
  }, on: (_trigger: string, handler: typeof textHandler) => { textHandler = handler; } };
  const project = { id: "p", displayName: "Project" }; let stored: Record<string, unknown> | undefined;
  const service = { list: jest.fn(() => stored ? [stored] : []), availableProjects: jest.fn(() => [project]),
    details: jest.fn((id: string) => stored && stored.id === id ? { task: stored, targets: [{ taskId: id, projectId: "p", prompt: "Do work" }] } : undefined),
    save: jest.fn((input: Record<string, unknown>, id?: string) => (stored = { ...input, id: id ?? "task", enabled: true,
      nextRunAt: Date.now() + 1000, createdAt: 1, updatedAt: 1 })), toggle: jest.fn(), runNow: jest.fn(() => Promise.resolve()), remove: jest.fn(() => { stored = undefined; }) };
  new ScheduledTaskRouter(provided ?? service as never).register(bot as never);
  const callback = { chat: { id: -100 }, from: { id: 7 }, callbackQuery: { message: {} },
    reply: jest.fn(() => Promise.resolve()), editMessageText: jest.fn(() => Promise.resolve()),
    answerCallbackQuery: jest.fn(() => Promise.resolve()) };
  const invoke = async (value: string) => {
    const direct = exact.get(value); if (direct) return direct(callback as never);
    const item = patterns.find(([pattern]) => pattern.test(value)); if (!item) throw new Error(`Missing handler: ${value}`);
    const match = item[0].exec(value)!; return item[1]({ ...callback, match } as never);
  };
  const input = async (text: string) => textHandler({ chat: { id: -100 }, from: { id: 7 }, message: { text }, reply: callback.reply } as never, jest.fn());
  return { service, callback, invoke, input };
}

it("creates a multi-project-capable scheduled task entirely through menu callbacks and replies", async () => {
  const { service, callback, invoke, input } = harness();
  await invoke("menu:tasks"); expect(callback.editMessageText).toHaveBeenLastCalledWith(expect.stringContaining("Задачи по времени"), expect.any(Object));
  await invoke("tasks:create"); await input("Morning report");
  expect(callback.reply).toHaveBeenLastCalledWith(expect.stringContaining("Выбор проектов"), expect.any(Object));
  await invoke("tasks:project:p"); await invoke("tasks:projects:done"); await invoke("tasks:kind:daily");
  await input("09:00"); await invoke("tasks:catchup:on"); await input("Europe/Moscow");
  await input("{task} — {date} {time}"); await invoke("tasks:prompts:common"); await input("Do work"); await invoke("tasks:save");
  expect(service.save).toHaveBeenCalledWith(expect.objectContaining({ name: "Morning report", timezone: "Europe/Moscow",
    catchUp: true, schedule: { kind: "daily", localTime: "09:00" },
    targets: [{ projectId: "p", prompt: "Do work" }] }), undefined);
});

it("opens edit, toggles, runs, confirms deletion, and deletes through menu", async () => {
  const { service, invoke, input } = harness();
  await invoke("tasks:create"); await input("Task"); await invoke("tasks:project:p"); await invoke("tasks:projects:done");
  await invoke("tasks:kind:daily"); await input("10:00"); await invoke("tasks:catchup:off"); await input("UTC");
  await input("{task}"); await invoke("tasks:prompts:common"); await input("Do work"); await invoke("tasks:save");
  await invoke("tasks:edit:task"); expect(service.details).toHaveBeenCalledWith("task");
  await invoke("tasks:toggle:task"); expect(service.toggle).toHaveBeenCalledWith("task");
  await invoke("tasks:run:task"); expect(service.runNow).toHaveBeenCalledWith("task");
  await invoke("tasks:delete:task"); await invoke("tasks:delete-confirm:task"); expect(service.remove).toHaveBeenCalledWith("task");
});

it("smokes menu creation through the real task service into a scheduled topic prompt", async () => {
  const db = new Database(":memory:"); db.pragma("foreign_keys = ON"); migrate(db);
  const projects = new ProjectRepository(db); projects.create({ id: "p", displayName: "Project", canonicalPath: "/p",
    origin: "existing", createdAt: 1, updatedAt: 1, archivedAt: null });
  const createChat = jest.fn(() => Promise.resolve({ project: projects.find("p")!, row: { id: "session-p" } }));
  const acceptScheduled = jest.fn(() => Promise.resolve("sent" as const));
  const service = new ScheduledTaskService(new ScheduledTaskRepository(db), projects,
    { createChat } as never, { acceptScheduled } as never);
  const { invoke, input } = harness(service);
  await invoke("tasks:create"); await input("Smoke"); await invoke("tasks:project:p"); await invoke("tasks:projects:done");
  await invoke("tasks:kind:daily"); await input("09:00"); await invoke("tasks:catchup:on"); await input("UTC");
  await input("{task}"); await invoke("tasks:prompts:common"); await input("Generate report"); await invoke("tasks:save");
  const task = service.list()[0]!; await invoke(`tasks:run:${task.id}`);
  expect(createChat).toHaveBeenCalledWith("p", "Smoke", expect.any(Function), "scheduled");
  expect(acceptScheduled).toHaveBeenCalledWith("session-p", expect.stringContaining("Generate report"), expect.any(String));
});

it("duplicates immediately with all parameters or changes selected fields before saving", async () => {
  const { service, callback, invoke, input } = harness();
  await invoke("tasks:create"); await input("Task"); await invoke("tasks:project:p"); await invoke("tasks:projects:done");
  await invoke("tasks:kind:daily"); await input("10:00"); await invoke("tasks:catchup:on"); await input("UTC");
  await input("{task}"); await invoke("tasks:prompts:common"); await input("Do work"); await invoke("tasks:save");
  await invoke("tasks:duplicate:task");
  expect(callback.editMessageText).toHaveBeenLastCalledWith(expect.stringContaining("Дублирование задачи"), expect.any(Object));
  await invoke("tasks:save");
  expect(service.save).toHaveBeenLastCalledWith(expect.objectContaining({ name: "Task — копия",
    schedule: { kind: "daily", localTime: "10:00" }, catchUp: true,
    targets: [{ projectId: "p", prompt: "Do work" }] }), undefined);

  await invoke("tasks:duplicate:task"); await invoke("tasks:duplicate-edit"); await input("Changed copy");
  await invoke("tasks:projects:done"); await invoke("tasks:kind:keep"); await invoke("tasks:catchup:on"); await input(".");
  await input("."); await invoke("tasks:prompts:common"); await input("."); await invoke("tasks:save");
  expect(service.save).toHaveBeenLastCalledWith(expect.objectContaining({ name: "Changed copy",
    schedule: { kind: "daily", localTime: "10:00" }, timezone: "UTC", titleTemplate: "{task}" }), undefined);
});
