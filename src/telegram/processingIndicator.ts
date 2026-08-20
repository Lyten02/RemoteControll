import type { Context } from "grammy";

export class ProcessingIndicator {
  private timer?: NodeJS.Timeout;
  private messageId?: number;
  constructor(private readonly context: Context, private readonly threadId: number) {}
  async start(): Promise<void> {
    await this.typing();
    const message = await this.context.reply("Обрабатываю сообщение…", { message_thread_id: this.threadId });
    this.messageId = message.message_id;
    this.timer = setInterval(() => void this.typing(), 4_000);
  }
  async queued(): Promise<void> { await this.finish("Сообщение добавлено в очередь."); }
  async finish(text?: string): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    if (!this.messageId) return;
    if (text) await this.context.api.editMessageText(this.context.chat!.id, this.messageId, text).catch(() => undefined);
    else await this.context.api.deleteMessage(this.context.chat!.id, this.messageId).catch(() => undefined);
  }
  private async typing(): Promise<void> {
    await this.context.api.sendChatAction(this.context.chat!.id, "typing", { message_thread_id: this.threadId }).catch(() => undefined);
  }
}
