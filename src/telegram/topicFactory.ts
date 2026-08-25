import type { Bot } from "grammy";
import { topicReplyKeyboard } from "./replyKeyboards.js";
import type { TopicFactory } from "./commandService.js";
import { ForumTopicIcons, type TopicVisualStatus } from "./topicStatus.js";

export function createTopicFactory(bot: Bot, chatId: bigint): TopicFactory {
  const id = String(chatId); const icons = new ForumTopicIcons(bot.api);
  return {
    create: async (title: string, status: TopicVisualStatus = "empty") => {
      const icon = await icons.id(status).catch(() => undefined);
      return (await bot.api.createForumTopic(id, title,
        icon ? { icon_custom_emoji_id: icon } : {})).message_thread_id;
    },
    controls: async (threadId: number) => {
      await bot.api.sendMessage(id, "Тема готова. Используйте кнопки под полем ввода.", {
        reply_markup: topicReplyKeyboard(), message_thread_id: threadId,
      });
    },
    close: async (threadId: number) => { await bot.api.closeForumTopic(id, threadId); },
    delete: async (threadId: number) => { await bot.api.deleteForumTopic(id, threadId); },
    status: async (threadId: number, status: TopicVisualStatus) => {
      const icon = await icons.id(status);
      if (icon) await bot.api.editForumTopic(id, threadId, { icon_custom_emoji_id: icon });
    },
  };
}
