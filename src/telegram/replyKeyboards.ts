import { Keyboard } from "grammy";

export const MENU_BUTTON = "Меню";
export const GENERAL_BUTTONS = {
  currentProject: "Текущий проект",
  reset: "Новый контекст",
  queue: "Очередь",
  activeTasks: "Активные задачи",
  menu: MENU_BUTTON,
} as const;

export const TOPIC_BUTTONS = {
  status: "Состояние",
  usage: "Использование",
  reset: "Новый контекст",
  queue: "Очередь",
  fork: "Fork",
  export: "Экспорт",
  share: "Поделиться",
  menu: MENU_BUTTON,
} as const;

export type TopicButtonAction = keyof typeof TOPIC_BUTTONS;

const topicActions = new Map<string, TopicButtonAction>(
  Object.entries(TOPIC_BUTTONS).map(([action, label]) => [label, action as TopicButtonAction]),
);
export type GeneralButtonAction = keyof typeof GENERAL_BUTTONS;
const generalActions = new Map<string, GeneralButtonAction>(
  Object.entries(GENERAL_BUTTONS).map(([action, label]) => [label, action as GeneralButtonAction]),
);


export function generalReplyKeyboard(): Keyboard {
  return new Keyboard()
    .text(GENERAL_BUTTONS.currentProject).text(GENERAL_BUTTONS.reset).row()
    .text(GENERAL_BUTTONS.queue).text(GENERAL_BUTTONS.activeTasks).row()
    .text(GENERAL_BUTTONS.menu)
    .persistent().resized().placeholder("Управление Общим чатом");
}

export function topicReplyKeyboard(): Keyboard {
  return new Keyboard()
    .text(TOPIC_BUTTONS.status).text(TOPIC_BUTTONS.usage).row()
    .text(TOPIC_BUTTONS.reset).text(TOPIC_BUTTONS.queue).row()
    .text(TOPIC_BUTTONS.fork).text(TOPIC_BUTTONS.export).row()
    .text(TOPIC_BUTTONS.share).text(TOPIC_BUTTONS.menu)
    .persistent().resized().placeholder("Управление OMP-темой");
}

export function topicButtonAction(text: string): TopicButtonAction | undefined {
  return topicActions.get(text);
}

export function generalButtonAction(text: string): GeneralButtonAction | undefined {
  return generalActions.get(text);
}
