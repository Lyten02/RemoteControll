import type { Bot, Context } from "grammy";
import type { AgentSettings } from "./agentSettings.js";
import { errorCard, replyOptions, type UiCard } from "./ui.js";

const threadId = (context: Context): number | undefined => context.callbackQuery?.message?.message_thread_id;

export class AgentSettingsRouter {
  constructor(private readonly settings: AgentSettings) {}
  register(bot: Bot): void {
    bot.callbackQuery("settings:open", (context) => this.render(context,
      () => this.settings.overview(BigInt(context.chat!.id), threadId(context))));
    bot.callbackQuery("settings:providers", (context) => this.render(context,
      () => this.settings.providers(BigInt(context.chat!.id), threadId(context))));
    bot.callbackQuery(/^settings:provider:(\d+)$/, (context) => this.render(context,
      () => this.settings.provider(BigInt(context.chat!.id), threadId(context), Number(context.match[1]))));
    bot.callbackQuery(/^settings:model:(\d+):(\d+)$/, (context) => this.render(context,
      () => this.settings.selectModel(BigInt(context.chat!.id), threadId(context),
        Number(context.match[1]), Number(context.match[2]))));
    bot.callbackQuery("settings:thinking", (context) => this.render(context,
      () => Promise.resolve(this.settings.thinking())));
    bot.callbackQuery(/^settings:thinking:(.+)$/, (context) => this.render(context,
      () => this.settings.selectThinking(BigInt(context.chat!.id), threadId(context), context.match[1]!)));
    bot.callbackQuery("settings:roles", (context) => this.render(context,
      () => Promise.resolve(this.settings.roleMenu())));
    bot.callbackQuery(/^settings:role:(.+)$/, (context) => this.render(context,
      () => this.settings.selectRole(BigInt(context.chat!.id), threadId(context), context.match[1]!)));
  }
  private async render(context: Context, load: () => Promise<UiCard>): Promise<void> {
    await context.answerCallbackQuery().catch(() => undefined);
    try {
      const item = await load();
      await context.editMessageText(item.text, replyOptions(item)).catch((error: unknown) => {
        if (!(error instanceof Error) || !error.message.includes("message is not modified")) throw error;
      });
    } catch (error) {
      const item = errorCard(error instanceof Error ? error.message : String(error));
      await context.reply(item.text, replyOptions(item));
    }
  }
}
