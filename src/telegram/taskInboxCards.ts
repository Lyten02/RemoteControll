import { InlineKeyboard } from "grammy";
import type { GeneralChatService } from "../application/generalChat.js";
import type { ProjectRecord, ProjectRepository } from "../persistence/projects.js";
import type { SessionRepository } from "../persistence/sessions.js";
import type { InboxTaskRecord, TaskInboxRepository, TaskStatus } from "../persistence/taskInbox.js";
import { card, escapeHtml, type UiCard } from "./ui.js";

export interface TaskCardSource {
  projects: ProjectRepository;
  sessionRows: SessionRepository;
  general: GeneralChatService;
}

const statusName: Record<TaskStatus, string> = {
  inbox: "требует распределения", queued: "в очереди", running: "выполняется",
  completed: "завершена", failed: "ошибка", cancelled: "отменена",
};

export function batchCard(batchId: string, tasks: InboxTaskRecord[]): UiCard {
  const lines = tasks.slice(0, 8).map((task, index) => `${index + 1}. ${escapeHtml(task.title)}`);
  if (tasks.length > 8) lines.push(`… ещё ${tasks.length - 8}`);
  return card(`Пакет задач · ${tasks.length}`, lines, new InlineKeyboard()
    .text("Все в очередь", `batch:enqueue:${batchId}`).text("Распределить", `batch:distribute:${batchId}`).row()
    .text("Один новый чат", `batch:new:${batchId}`).text("Отмена", `batch:cancel:${batchId}`));
}

export function taskCard(source: TaskCardSource, task: InboxTaskRecord): UiCard {
  const project = task.projectId ? source.projects.find(task.projectId) : undefined;
  const fork = task.route === "fork" && task.targetSessionId ? source.sessionRows.findFork(task.id) : undefined;
  const origin = task.sourceThreadId === null ? source.general.current(task.sourceChatId)
    : source.sessionRows.byTopic(task.sourceChatId, task.sourceThreadId);
  const lines = [`Проект: <b>${escapeHtml(project?.displayName ?? "не выбран")}</b>`,
    `Маршрут: ${task.route}`, `Статус: ${statusName[task.status]}`, `Позиция: ${task.position + 1}`,
    ...(task.lastError ? [`Ошибка: ${escapeHtml(task.lastError)}`] : []),
    ...(fork ? [`Fork из сессии ${escapeHtml(fork.sourceOmpSessionId.slice(0, 12))}`] : [])];
  const keyboard = new InlineKeyboard();
  if (task.status === "inbox") {
    keyboard.text("В текущий контекст", `task:general:${task.id}`).row();
    if (task.sourceThreadId !== null) keyboard.text("В текущую тему", `task:topic:${task.id}`).row();
    keyboard.text("Новый чат", `task:new:${task.id}`);
    if (origin?.sessionId && origin.sessionFile) keyboard.text("Fork", `task:fork:${task.id}`);
    keyboard.row().text("Выбрать проект", `task:choose:${task.id}`).text("Отложить", `task:defer:${task.id}`).row();
  } else if (task.status === "failed") {
    keyboard.text("Повторить", `task:retry:${task.id}`).text("Выбрать проект", `task:choose:${task.id}`).row();
  }
  if (["inbox", "queued", "running", "failed"].includes(task.status)) keyboard.text("Отменить", `task:cancel:${task.id}`);
  return card(task.title, lines, keyboard);
}

export function inboxCard(tasks: TaskInboxRepository, filter: string, page = 0): UiCard {
  const statuses: Record<string, TaskStatus[]> = {
    unassigned: ["inbox"], queued: ["queued", "running"], failed: ["failed"], completed: ["completed"],
  };
  const pageSize = 20; const result = tasks.listTasks({
    statuses: statuses[filter] ?? ["inbox"], limit: pageSize + 1, offset: page * pageSize });
  const rows = result.slice(0, pageSize);
  const lines = rows.length ? rows.map((task) => `${task.position + 1}. <b>${escapeHtml(task.title)}</b> · ${statusName[task.status]}`)
    : ["Задач в этом разделе нет."];
  const keyboard = new InlineKeyboard();
  for (const task of rows) keyboard.text(task.title.slice(0, 48), `task:open:${task.id}`).row();
  keyboard.text("Требуют распределения", "inbox:filter:unassigned:0").text("В очереди", "inbox:filter:queued:0").row()
    .text("Ошибки", "inbox:filter:failed:0").text("Завершённые", "inbox:filter:completed:0").row();
  if (page > 0) keyboard.text("Назад", `inbox:filter:${filter}:${page - 1}`);
  if (result.length > pageSize) keyboard.text("Далее", `inbox:filter:${filter}:${page + 1}`);
  keyboard.row().text("Добавить задачу", "inbox:add");
  return card("Task Inbox", lines, keyboard);
}

export function queueCard(tasks: TaskInboxRepository, page = 0): UiCard {
  const running = tasks.listTasks({ statuses: ["running"], limit: 20, offset: 0 });
  const pageSize = 20; const result = tasks.listTasks({ statuses: ["queued"], limit: pageSize + 1, offset: page * pageSize });
  const queued = result.slice(0, pageSize);
  const lines = [running.length ? `Выполняются: ${running.map((task) => `<b>${escapeHtml(task.title)}</b>`).join(", ")}` : "Сейчас ничего не выполняется.",
    ...queued.map((task, index) => `${page * pageSize + index + 1}. ${escapeHtml(task.title)}`)];
  const keyboard = new InlineKeyboard();
  for (const task of running) keyboard.text(`Остановить: ${task.title.slice(0, 35)}`, `queue:cancel:${task.id}`).row();
  for (const task of queued) keyboard.text(task.title.slice(0, 48), `task:open:${task.id}`).row();
  if (page > 0) keyboard.text("Назад", `queue:page:${page - 1}`);
  if (result.length > pageSize) keyboard.text("Далее", `queue:page:${page + 1}`);
  keyboard.row().text("Изменить порядок", "queue:reorder").text("Добавить задачу", "inbox:add").row()
    .text("Обновить", `queue:page:${page}`);
  return card("Очередь", lines, keyboard);
}

export function projectChoice(projects: ProjectRepository, taskId: string, page = 0, query = ""): UiCard {
  const pageSize = 10; const rows = query ? projects.search(query, pageSize + 1, page * pageSize)
    : projects.list(pageSize + 1, page * pageSize); const keyboard = new InlineKeyboard();
  for (const project of rows.slice(0, pageSize))
    keyboard.text(project.displayName.slice(0, 48), `task:project:${taskId}:${project.id}`).row();
  if (page > 0) keyboard.text("Назад", `task:projects:${taskId}:${page - 1}`);
  if (rows.length > pageSize) keyboard.text("Далее", `task:projects:${taskId}:${page + 1}`);
  keyboard.row().text("Поиск", `task:project-search:${taskId}`);
  return card("Выберите проект", rows.length ? ["Проект будет сохранён у задачи."] : ["Нет доступных проектов."], keyboard);
}

export const parseMenuCard = (): UiCard => card("Разобрать на задачи", ["Выберите способ разбора."],
  new InlineKeyboard().text("Список", "tasks:parse:list").text("Абзацы", "tasks:parse:paragraphs"));

export const currentProjectCard = (project: ProjectRecord): UiCard => card("Текущий проект",
  [`<b>${escapeHtml(project.displayName)}</b>`, escapeHtml(project.canonicalPath)]);

export function taskErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (/must be inactive/i.test(message))
    return "Для Fork сначала остановите OMP-сессию в меню темы, затем повторите операцию.";
  return /active turn|reserved for fork|queued prompts/i.test(message)
    ? "Сейчас идёт ответ OMP. Дождитесь завершения или нажмите «Остановить ответ», затем повторите Fork."
    : message;
}
