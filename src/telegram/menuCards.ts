import { InlineKeyboard } from "grammy";
import { card, code, type UiCard } from "./ui.js";

export function mainMenu(): UiCard {
  return card("Меню управления", ["Выберите раздел. Все действия доступны кнопками — slash-команды больше не нужны."],
    new InlineKeyboard()
      .text("Проекты", "menu:projects").text("Текущая тема", "menu:session").row()
      .text("Задачи по времени", "menu:tasks").row()
      .text("Состояние", "menu:diagnostics").text("Daemon", "menu:daemon"));
}

export function projectsMenu(): UiCard {
  return card("Проекты", ["Подключите проект или откройте список, чтобы создать новый чат."],
    new InlineKeyboard().text("Список проектов", "projects:list").row()
      .text("Создать папку", "menu:input:create").text("Открыть папку", "menu:input:open").row()
      .text("Клонировать Git", "menu:input:clone").row().text("Назад", "menu:main"));
}

export function sessionMenu(): UiCard {
  return card("Текущая тема", ["Действия применяются к теме, в которой открыто это меню."],
    new InlineKeyboard().text("Возобновить", "menu:do:resume").row()
      .text("Новый контекст, оставить историю", "menu:confirm:reset").row()
      .text("Настройки агента", "settings:open").row()
      .text("Поделиться", "menu:do:share").text("Закрыть доступ", "menu:do:unshare").row()
      .text("Экспорт", "menu:export").text("Архивировать", "menu:confirm:archive").row()
      .text("Очистить историю и пересоздать тему", "menu:confirm:clear").row()
      .text("Удалить тему", "menu:confirm:stop").row()
      .text("Назад", "menu:main"));
}


export function diagnosticsMenu(): UiCard {
  return card("Состояние", ["Информация о сессиях, моделях и окружении."],
    new InlineKeyboard().text("Статус", "menu:do:status").text("Модели", "menu:do:models").row()
      .text("Использование", "menu:do:usage").text("Статистика", "menu:do:stats").row()
      .text("Обновления", "menu:do:update").text("Диагностика", "menu:do:doctor").row()
      .text("Назад", "menu:main"));
}

export function daemonMenu(): UiCard {
  return card("Daemon", ["Сервисные операции управления ботом."],
    new InlineKeyboard().text("Пересобрать и перезапустить", "menu:confirm:hot_reload").row()
      .text("Удалить все темы", "menu:confirm:stop_all").row().text("Назад", "menu:main"));
}

export function exportMenu(): UiCard {
  return card("Экспорт сессии", ["Выберите формат файла."],
    new InlineKeyboard().text("HTML", "menu:do:export:html").text("JSON", "menu:do:export:json").row()
      .text("Markdown", "menu:do:export:markdown").row().text("Назад", "menu:session"));
}

export function confirmationMenu(action: string, threadId?: number): UiCard {
  const labels: Record<string, string> = {
    reset: "начать новый контекст в текущей теме",
    archive: "закрыть и архивировать текущую тему", clear: "удалить текущую тему и создать чистую замену",
    stop: "удалить текущую тему", stop_all: "удалить все темы, созданные ботом, в этой группе",
    hot_reload: "пересобрать код и перезапустить daemon",
  };
  const scope = threadId ? `Тема: ${code(String(threadId))}` : "Область: вся настроенная группа";
  return card("Подтверждение", [`Вы собираетесь: <b>${labels[action] ?? action}</b>.`, scope, "Это действие изменит состояние Telegram или daemon."],
    new InlineKeyboard().text("Подтвердить", `menu:do:${action}`).text("Отмена", "menu:main"));
}
