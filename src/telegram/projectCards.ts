import { InlineKeyboard } from "grammy";
import type { ProjectRecord } from "../persistence/projects.js";
import { card, code, escapeHtml, shortId, type UiCard } from "./ui.js";

export function projectsCard(projects: ProjectRecord[]): UiCard {
  if (!projects.length) {
    return card("Проекты", ["Пока нет зарегистрированных проектов.", "",
      "Добавьте проект через раздел «Проекты» в меню или командой /open &lt;путь&gt;."],
      new InlineKeyboard().text("Обновить", "projects:list").text("Меню", "menu:projects"));
  }
  const lines = projects.map((project, index) => `<b>${index + 1}. ${escapeHtml(project.displayName)}</b>\n${code(project.canonicalPath)}\nID: ${code(shortId(project.id))}`);
  const keyboard = new InlineKeyboard();
  for (const project of projects.slice(0, 10)) keyboard.text(`Открыть ${project.displayName}`, `project:${project.id}`).row();
  keyboard.text("Обновить", "projects:list").text("Меню", "menu:projects");
  return card(`Проекты · ${projects.length}`, lines, keyboard);
}
export function projectCard(project: ProjectRecord): UiCard {
  const keyboard = new InlineKeyboard().text("Новый чат", `newchat:${project.id}`).row().text("К списку", "projects:list");
  return card(project.displayName, [`Путь: ${code(project.canonicalPath)}`, `ID: ${code(project.id)}`, `Источник: ${escapeHtml(project.origin)}`], keyboard);
}
export function projectCreatedCard(project: ProjectRecord, action: string): UiCard {
  return card(action, [`<b>${escapeHtml(project.displayName)}</b>`, code(project.canonicalPath), "", "Нажмите кнопку, чтобы создать OMP-чат."],
    new InlineKeyboard().text("Создать чат", `newchat:${project.id}`).row().text("Все проекты", "projects:list").text("Меню", "menu:projects"));
}
