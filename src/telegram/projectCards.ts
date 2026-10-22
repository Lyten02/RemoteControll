import { InlineKeyboard } from "grammy";
import type { ProjectRecord } from "../persistence/projects.js";
import { card, code, escapeHtml, shortId, type UiCard } from "./ui.js";

export interface ProjectsCardOptions {
  page?: number;
  total?: number;
  query?: string;
  queryId?: string | undefined;
  selectGeneral?: boolean;
  pageSize?: number;
}

export function projectsCard(projects: ProjectRecord[], options: ProjectsCardOptions = {}): UiCard {
  const page = options.page ?? 0;
  const pageSize = options.pageSize ?? 10;
  const total = options.total ?? projects.length;
  const query = options.query?.trim() ?? "";
  const suffix = options.selectGeneral ? ":general" : "";
  const pageSuffix = options.queryId ? `:${options.queryId}${suffix}` : suffix;
  if (!projects.length) {
    return card("Проекты", [query ? `По запросу «${escapeHtml(query)}» ничего не найдено.` : "Пока нет зарегистрированных проектов.", "",
      "Добавьте проект через раздел «Проекты» в меню или командой /open, либо измените запрос поиска."],
    new InlineKeyboard().text("Поиск", `projects:search${suffix}`).text("Обновить", `projects:page:0${pageSuffix}`).row()
      .text("Меню", "menu:projects"));
  }
  const start = page * pageSize;
  const lines = projects.map((project, index) => `<b>${start + index + 1}. ${escapeHtml(project.displayName)}</b>\n${code(project.canonicalPath)}\nID: ${code(shortId(project.id))}`);
  const keyboard = new InlineKeyboard();
  for (const project of projects) keyboard.text(project.displayName.slice(0, 48),
    `${options.selectGeneral ? "general:project" : "project"}:${project.id}`).row();
  if (page > 0) keyboard.text("Назад", `projects:page:${page - 1}${pageSuffix}`);
  if (start + projects.length < total) keyboard.text("Далее", `projects:page:${page + 1}${pageSuffix}`);
  if (page > 0 || start + projects.length < total) keyboard.row();
  keyboard.text("Поиск", `projects:search${suffix}`).text("Обновить", `projects:page:${page}${pageSuffix}`).row()
    .text("Меню", "menu:projects");
  return card(`Проекты · ${total}${query ? ` · «${escapeHtml(query)}»` : ""}`, lines, keyboard);
}

export function projectCard(project: ProjectRecord): UiCard {
  const keyboard = new InlineKeyboard()
    .text("Использовать в Общем чате", `general:project:${project.id}`).row()
    .text("Новый чат", `newchat:${project.id}`).row().text("К списку", "projects:page:0");
  return card(project.displayName, [`Путь: ${code(project.canonicalPath)}`, `ID: ${code(project.id)}`, `Источник: ${escapeHtml(project.origin)}`], keyboard);
}

export function projectCreatedCard(project: ProjectRecord, action: string): UiCard {
  return card(action, [`<b>${escapeHtml(project.displayName)}</b>`, code(project.canonicalPath), "", "Нажмите кнопку, чтобы создать OMP-чат или выбрать проект для Общего чата."],
    new InlineKeyboard().text("Использовать в Общем чате", `general:project:${project.id}`).row()
      .text("Создать чат", `newchat:${project.id}`).row().text("Все проекты", "projects:page:0").text("Меню", "menu:projects"));
}
