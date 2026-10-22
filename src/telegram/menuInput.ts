import type { Context, NextFunction } from "grammy";
import type { MenuServices } from "./menuRouter.js";
import { MenuActions } from "./menuActions.js";
import { mainMenu } from "./menuCards.js";
import {
  generalButtonAction,
  MENU_BUTTON,
  topicButtonAction,
} from "./replyKeyboards.js";
import { errorCard, replyOptions, type UiCard } from "./ui.js";

export type InputAction = "create" | "open" | "clone";
interface PendingMenuInput { kind: "menu"; action: InputAction; promptMessageId: number; expiresAt: number }
interface PendingProjectSearch {
  kind: "projectSearch";
  selectGeneral: boolean;
  promptMessageId: number;
  expiresAt: number;
}
type PendingConversationInput = PendingMenuInput | PendingProjectSearch;
const INPUT_TTL_MS = 5 * 60_000;

export const menuThreadId = (context: Context): number | undefined =>
  context.callbackQuery?.message?.message_thread_id ?? context.message?.message_thread_id;

function inputKey(context: Context): string | undefined {
  if (context.chat?.id === undefined || context.from?.id === undefined) return undefined;
  return `${context.chat.id}:${menuThreadId(context) ?? 0}:${context.from.id}`;
}

export class ConversationInputRegistry {
  private readonly pending = new Map<string, PendingConversationInput>();

  set(context: Context, pending: Omit<PendingMenuInput, "expiresAt"> | Omit<PendingProjectSearch, "expiresAt">): void {
    const key = inputKey(context);
    if (!key) throw new Error("Input context has no chat or owner");
    const now = Date.now();
    for (const [candidate, value] of this.pending)
      if (value.expiresAt <= now) this.pending.delete(candidate);
    this.pending.set(key, { ...pending, expiresAt: now + INPUT_TTL_MS });
  }

  take<K extends PendingConversationInput["kind"]>(
    context: Context,
    kind: K,
  ): Extract<PendingConversationInput, { kind: K }> | undefined {
    const key = inputKey(context);
    if (!key) return undefined;
    const pending = this.pending.get(key);
    if (!pending) return undefined;
    if (pending.expiresAt <= Date.now()) {
      this.pending.delete(key);
      return undefined;
    }
    if (pending.kind !== kind || context.message?.reply_to_message?.message_id !== pending.promptMessageId)
      return undefined;
    this.pending.delete(key);
    return pending as Extract<PendingConversationInput, { kind: K }>;
  }

  cancel(context: Context): void {
    const key = inputKey(context);
    if (key) this.pending.delete(key);
  }
}

export class MenuInput {
  constructor(
    private readonly services: MenuServices,
    private readonly actions: MenuActions,
    private readonly inputs: ConversationInputRegistry,
  ) {}

  async request(context: Context, action: InputAction): Promise<void> {
    const prompts = {
      create: "Отправьте путь новой папки.",
      open: "Отправьте путь существующей папки.",
      clone: "Отправьте URL репозитория и путь через пробел.",
    };
    const topic = menuThreadId(context);
    await context.answerCallbackQuery().catch(() => undefined);
    const prompt = await context.reply(`${prompts[action]}\n\nДля отмены нажмите «Меню» или отправьте /menu.`, {
      reply_markup: { force_reply: true, selective: true },
      ...(topic ? { message_thread_id: topic } : {}),
    });
    this.inputs.set(context, { kind: "menu", action, promptMessageId: prompt.message_id });
  }

  async consume(context: Context, next: NextFunction): Promise<void> {
    const text = context.message?.text?.trim() ?? "";
    if (text === MENU_BUTTON) {
      this.inputs.cancel(context);
      await this.reply(context, mainMenu());
      return;
    }
    if (context.message?.text?.startsWith("/")) {
      await next();
      return;
    }
    const pending = this.inputs.take(context, "menu");
    if (pending) {
      await this.consumePending(context, pending);
      return;
    }
    const topic = menuThreadId(context);
    if (!topic) {
      const action = generalButtonAction(text);
      if (!action) {
        await next();
        return;
      }
      if (!await this.actions.handleGeneral(context, action)) await next();
      return;
    }
    const action = topicButtonAction(text);
    if (!action || action === "queue" || action === "fork") {
      await next();
      return;
    }
    await this.actions.handleTopic(context, topic, action);
  }

  private async consumePending(context: Context, pending: PendingMenuInput): Promise<void> {
    try {
      const text = context.message?.text?.trim();
      if (!text) throw new Error("Введите значение.");
      let item: UiCard;
      if (pending.action === "create") item = await this.services.commands.create(text);
      else if (pending.action === "open") item = await this.services.commands.open(text);
      else {
        const match = text.match(/^(\S+)\s+(.+)$/);
        if (!match) throw new Error("Отправьте URL и путь через пробел.");
        item = await this.services.commands.clone(match[1]!, match[2]!);
      }
      await this.reply(context, item);
    } catch (error) {
      await this.reply(context, errorCard(error instanceof Error ? error.message : String(error)));
    }
  }

  private async reply(context: Context, item: UiCard): Promise<void> {
    await context.reply(item.text, replyOptions(item));
  }
}
