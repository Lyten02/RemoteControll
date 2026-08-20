import { InputFile, type Api } from "grammy";
import { CapabilityRepository, type CapabilityScope } from "../persistence/capabilities.js";
import { telegramAction, type TelegramAction } from "./actionTypes.js";
import { validateOutbound } from "./mediaPolicy.js";
import { splitTelegramText } from "./textSplitter.js";

const adminOperations = new Set(["create_topic", "rename_topic", "close_topic", "reopen_topic", "pin_message",
  "unpin_message", "ban_member", "unban_member", "restrict_member", "promote_member"]);

export class TelegramActionExecutor {
  constructor(private readonly api: Api, private readonly roots: string[], private readonly capabilities: CapabilityRepository) {}
  async propose(input: unknown, scope: CapabilityScope): Promise<{ confirmationId?: string; result?: unknown }> {
    const action = telegramAction.parse(input);
    if (action.chatId !== String(scope.chatId) || action.threadId !== scope.threadId) throw new Error("Action target is outside session binding");
    if (adminOperations.has(action.operation)) {
      return { confirmationId: this.capabilities.create(scope, action, Date.now() + 5 * 60_000) };
    }
    return { result: await this.execute(action) };
  }
  async confirm(id: string, scope: CapabilityScope): Promise<unknown> {
    return this.execute(telegramAction.parse(this.capabilities.consume(id, scope)));
  }
  private async execute(action: TelegramAction): Promise<unknown> {
    const chat = action.chatId;
    if (action.operation === "send_text" || action.operation === "reply_text") {
      const results = [];
      for (const chunk of splitTelegramText(action.text!)) results.push(await this.api.sendMessage(chat, chunk,
        { ...(action.threadId ? { message_thread_id: action.threadId } : {}),
          ...(action.replyTo ? { reply_parameters: { message_id: action.replyTo, ...(action.quote ? { quote: action.quote,
            ...(action.quotePosition === undefined ? {} : { quote_position: action.quotePosition }) } : {}) } } : {}) }));
      return results;
    }
    if (action.operation === "send_media") {
      const file = await validateOutbound(action.path!, this.roots);
      return this.api.sendDocument(chat, new InputFile(file.path), { ...(action.caption ? { caption: action.caption } : {}),
        ...(action.threadId ? { message_thread_id: action.threadId } : {}) });
    }
    if (action.operation === "delete_own_message") return this.api.deleteMessage(chat, action.messageId!);
    if (action.operation === "pin_message") return this.api.pinChatMessage(chat, action.messageId!);
    if (action.operation === "unpin_message") return this.api.unpinChatMessage(chat, action.messageId);
    if (action.operation === "ban_member") return this.api.banChatMember(chat, action.userId!,
      action.until === undefined ? {} : { until_date: action.until });
    if (action.operation === "unban_member") return this.api.unbanChatMember(chat, action.userId!);
    throw new Error(`Unsupported Telegram operation: ${action.operation}`);
  }
}
