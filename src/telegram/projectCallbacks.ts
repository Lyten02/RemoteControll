import type { Bot, Context } from "grammy";
import type { GeneralChatService } from "../application/generalChat.js";
import type { CommandService } from "./commandService.js";
import { projectCard } from "./projectCards.js";
import { errorCard, replyOptions } from "./ui.js";

export interface ProjectSearchInputs {
  set(context: Context, pending: { kind: "projectSearch"; selectGeneral: boolean; promptMessageId: number }): void;
  take(context: Context, kind: "projectSearch"): { selectGeneral: boolean } | undefined;
  cancel(context: Context): void;
}

type FallbackSearchRegistry = Map<string, { selectGeneral: boolean; promptMessageId: number }>;

const searchKey = (context: Context): string => {
  const thread = context.callbackQuery?.message?.message_thread_id ?? context.message?.message_thread_id ?? 0;
  return `${context.chat?.id}:${thread}:${context.from?.id}`;
};

function resolveSearch(
  context: Context,
  inputs?: ProjectSearchInputs,
  fallback?: FallbackSearchRegistry,
): boolean | undefined {
  if (inputs) return inputs.take(context, "projectSearch")?.selectGeneral;
  if (!fallback) return undefined;
  const key = searchKey(context);
  const found = fallback.get(key);
  if (!found || context.message?.reply_to_message?.message_id !== found.promptMessageId) return undefined;
  fallback.delete(key);
  return found.selectGeneral;
}

function registerSearchListeners(
  bot: Bot,
  commands: CommandService,
  inputs?: ProjectSearchInputs,
  fallback?: FallbackSearchRegistry,
): void {
  bot.callbackQuery(/^projects:search(:general)?$/, async (context) => {
    await context.answerCallbackQuery().catch(() => undefined);
    const selectGeneral = Boolean(context.match[1]);
    const thread = context.callbackQuery?.message?.message_thread_id;
    const prompt = await context.reply("Введите часть названия или пути проекта.\n\nДля отмены отправьте /menu.", {
      reply_markup: { force_reply: true, selective: true },
      ...(thread ? { message_thread_id: thread } : {}),
    });
    if (inputs) inputs.set(context, { kind: "projectSearch", selectGeneral, promptMessageId: prompt.message_id });
    else fallback?.set(searchKey(context), { selectGeneral, promptMessageId: prompt.message_id });
  });

  if (typeof (bot as { on?: unknown }).on === "function") {
    bot.on("message:text", async (context, next) => {
      if (context.message.text.startsWith("/")) {
        if (inputs) inputs.cancel(context);
        else fallback?.delete(searchKey(context));
        await next();
        return;
      }
      const selectGeneral = resolveSearch(context, inputs, fallback);
      if (selectGeneral === undefined) {
        await next();
        return;
      }
      const item = commands.projectsList(0, context.message.text, selectGeneral);
      await context.reply(item.text, replyOptions(item));
    });
  }
}

export function registerProjectCallbacks(
  bot: Bot,
  commands: CommandService,
  general?: GeneralChatService,
  inputs?: ProjectSearchInputs,
): void {
  const fallback = new Map<string, { selectGeneral: boolean; promptMessageId: number }>();

  bot.callbackQuery("projects:list", async (context) => {
    const item = commands.projectsList();
    await context.answerCallbackQuery().catch(() => undefined);
    await context.editMessageText(item.text, replyOptions(item)).catch((error: unknown) => {
      if (!(error instanceof Error) || !error.message.includes("message is not modified")) throw error;
    });
  });

  bot.callbackQuery(/^project:(.+)$/, async (context) => {
    const project = commands.project(context.match[1]!);
    const item = project ? projectCard(project) : errorCard("Проект больше не существует.");
    await context.answerCallbackQuery().catch(() => undefined);
    await context.editMessageText(item.text, replyOptions(item)).catch(() => undefined);
  });

  bot.callbackQuery(/^projects:page:(\d+)(?::([a-f0-9]{8}))?(:general)?$/, async (context) => {
    await context.answerCallbackQuery().catch(() => undefined);
    const page = Number(context.match[1]);
    const queryId = context.match[2];
    const isGeneral = Boolean(context.match[3]);
    const query = queryId ? (commands.resolveSearchQuery(queryId) ?? "") : "";
    const item = commands.projectsList(page, query, isGeneral, queryId);
    await context.editMessageText(item.text, replyOptions(item)).catch(() => undefined);
  });

  registerSearchListeners(bot, commands, inputs, fallback);

  bot.callbackQuery(/^general:project:(.+)$/, async (context) => {
    await context.answerCallbackQuery().catch(() => undefined);
    if (!context.chat || !general) {
      await context.reply("Выбор проекта для Общего чата сейчас недоступен.");
      return;
    }
    try {
      const selected = general.selectProject(String(context.chat.id), context.match[1]!);
      const item = projectCard(selected.project);
      item.text += "\n\n<b>Активный проект Общего чата</b>";
      await context.editMessageText(item.text, replyOptions(item)).catch(() => undefined);
    } catch (error) {
      const item = errorCard(error instanceof Error ? error.message : String(error));
      await context.reply(item.text, replyOptions(item));
    }
  });
}
