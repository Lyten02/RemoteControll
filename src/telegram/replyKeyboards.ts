import { Keyboard } from "grammy";

export const MENU_BUTTON = "Меню";
export const TOPIC_BUTTONS = {
  status: "Состояние",
  usage: "Использование",
  reset: "Новый контекст",
  export: "Экспорт",
  share: "Поделиться",
  menu: MENU_BUTTON,
} as const;

export type TopicButtonAction = keyof typeof TOPIC_BUTTONS;

const topicActions = new Map<string, TopicButtonAction>(
  Object.entries(TOPIC_BUTTONS).map(([action, label]) => [label, action as TopicButtonAction]),
);

export function generalReplyKeyboard(): Keyboard {
  return new Keyboard().text(MENU_BUTTON).persistent().resized().placeholder("Выберите действие");
}

export function topicReplyKeyboard(): Keyboard {
  return new Keyboard()
    .text(TOPIC_BUTTONS.status).text(TOPIC_BUTTONS.usage).row()
    .text(TOPIC_BUTTONS.reset).text(TOPIC_BUTTONS.export).row()
    .text(TOPIC_BUTTONS.share).text(TOPIC_BUTTONS.menu)
    .persistent().resized().placeholder("Управление OMP-темой");
}

export function topicButtonAction(text: string): TopicButtonAction | undefined {
  return topicActions.get(text);
}
