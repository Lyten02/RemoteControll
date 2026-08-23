import { InlineKeyboard } from "grammy";
import type { ScheduledTaskDetails } from "../application/scheduledTaskService.js";
import type { ScheduledTaskRecord } from "../persistence/scheduledTasks.js";
import { describeSchedule } from "../application/scheduleTime.js";
import { card, code, escapeHtml, type UiCard } from "./ui.js";

export function tasksMenu(tasks: ScheduledTaskRecord[]): UiCard {
  const keyboard = new InlineKeyboard().text("Создать задачу", "tasks:create").row();
  for (const task of tasks) keyboard.text(`${task.enabled ? "●" : "○"} ${task.name}`.slice(0, 40), `tasks:view:${task.id}`).row();
  keyboard.text("Назад", "menu:main");
  return card("Задачи по времени", tasks.length ? ["Выберите задачу для просмотра или изменения."] : ["Задач пока нет."], keyboard);
}
export function taskCard(details: ScheduledTaskDetails, projectName: (id: string) => string): UiCard {
  const { task, targets } = details; const next = task.nextRunAt === null ? "нет" : new Intl.DateTimeFormat("ru-RU", {
    timeZone: task.timezone, dateStyle: "medium", timeStyle: "short" }).format(task.nextRunAt);
  return card(task.name, [
    `Статус: <b>${task.enabled ? "включена" : "выключена"}</b>`,
    `Расписание: ${escapeHtml(describeSchedule(task.schedule))}`,
    `Часовой пояс: ${code(task.timezone)}`, `Следующий запуск: ${escapeHtml(next)}`,
    `Проверка пропуска: <b>${task.catchUp ? "включена" : "выключена"}</b>`,
    `Проекты: ${escapeHtml(targets.map((target) => projectName(target.projectId)).join(", "))}`,
    `Шаблон темы: ${code(task.titleTemplate)}`,
  ], new InlineKeyboard().text("Изменить", `tasks:edit:${task.id}`).text("Дублировать", `tasks:duplicate:${task.id}`).row()
    .text(task.enabled ? "Выключить" : "Включить", `tasks:toggle:${task.id}`).text("Запустить сейчас", `tasks:run:${task.id}`).row()
    .text("Удалить", `tasks:delete:${task.id}`).row().text("Назад", "menu:tasks"));
}
export function scheduleKindCard(hasCurrent = false): UiCard {
  const keyboard = new InlineKeyboard()
    .text("Однократно", "tasks:kind:once").text("Ежедневно", "tasks:kind:daily").row()
    .text("По дням недели", "tasks:kind:weekly").text("Ежемесячно", "tasks:kind:monthly").row();
  if (hasCurrent) keyboard.text("Оставить текущее", "tasks:kind:keep").row();
  return card("Расписание", ["Выберите тип запуска."], keyboard.text("Отмена", "menu:tasks"));
}
export function catchUpCard(): UiCard {
  return card("Проверка выполнения", [
    "Включить: после запуска бот проверит, выполнялась ли задача сегодня после заданного времени, и запустит её при пропуске.",
    "Выключить: задача сработает только если daemon работает в назначенное время.",
  ], new InlineKeyboard().text("Проверять пропуск", "tasks:catchup:on").row()
    .text("Только точное время", "tasks:catchup:off").row().text("Отмена", "menu:tasks"));
}
export function promptModeCard(): UiCard {
  return card("Промпты", ["Один промпт можно отправлять во все проекты либо задать отдельный для каждого."],
    new InlineKeyboard().text("Один для всех", "tasks:prompts:common").row()
      .text("Разные по проектам", "tasks:prompts:separate").row().text("Отмена", "menu:tasks"));
}
export function projectSelectionCard(selected: Set<string>, projects: Array<{ id: string; displayName: string }>): UiCard {
  const keyboard = new InlineKeyboard();
  for (const project of projects) keyboard.text(`${selected.has(project.id) ? "✓" : "○"} ${project.displayName}`.slice(0, 40), `tasks:project:${project.id}`).row();
  if (selected.size) keyboard.text("Продолжить", "tasks:projects:done").row();
  keyboard.text("Отмена", "menu:tasks");
  return card("Выбор проектов", ["Выберите один или несколько проектов."], keyboard);
}
export function taskConfirmation(lines: string[]): UiCard {
  return card("Подтверждение задачи", lines, new InlineKeyboard().text("Сохранить", "tasks:save").text("Отмена", "menu:tasks"));
}
export function deleteTaskConfirmation(task: ScheduledTaskRecord): UiCard {
  return card("Удаление задачи", [`Будет удалена задача <b>${escapeHtml(task.name)}</b>.`, "Уже созданные темы останутся без изменений."],
    new InlineKeyboard().text("Удалить", `tasks:delete-confirm:${task.id}`).text("Отмена", `tasks:view:${task.id}`));
}
export function duplicateTaskConfirmation(lines: string[]): UiCard {
  return card("Дублирование задачи", lines, new InlineKeyboard()
    .text("Сохранить копию", "tasks:save").row().text("Изменить параметры", "tasks:duplicate-edit").row()
    .text("Отмена", "menu:tasks"));
}
