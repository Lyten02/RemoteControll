import { InlineKeyboard, type Api, type Context } from "grammy";
export interface ProcessingIndicatorTarget { directApi: true; api: Api; chatId: string | number }

export class ProcessingIndicator {
  private typingTimer: NodeJS.Timeout | undefined;
  private statusTimer: NodeJS.Timeout | undefined;
  private messageId: number | undefined;
  private startedAt?: number;
  private lastProgressAt?: number;
  private stage = "Ожидаю первый ответ агента";
  private finished = false;
  private turnId = "";
  constructor(private readonly context: Context | ProcessingIndicatorTarget, private readonly threadId: number,
    private readonly statusEditIntervalMs = 5_000, private readonly now = Date.now,
    private readonly refreshable = true) {}
  turn(id: string): void { this.turnId = id; }
  async start(): Promise<void> {
    this.startedAt = this.now();
    await this.typing();
    const keyboard = this.statusKeyboard();
    const message = await this.send(this.statusText(), keyboard);
    this.messageId = message.message_id;
    this.typingTimer = setInterval(() => void this.typing(), 4_000);
    this.statusTimer = setInterval(() => void this.refresh(), this.statusEditIntervalMs);
  }
  progress(event?: unknown): void {
    if (this.finished) return;
    this.lastProgressAt = this.now();
    const stage = this.eventStage(event);
    if (stage && stage !== this.stage) {
      this.stage = stage;
      void this.refresh();
    }
  }
  async queued(queueId: string, activeTurnId: string): Promise<void> {
    this.turnId = activeTurnId;
    const keyboard = this.stopKeyboard().text("Delete", `queue:delete:${queueId}`);
    await this.finish("Сообщение добавлено в очередь.", keyboard);
  }
  async finish(text?: string, keyboard?: InlineKeyboard): Promise<void> {
    this.finished = true;
    if (this.typingTimer) clearInterval(this.typingTimer);
    if (this.statusTimer) clearInterval(this.statusTimer);
    this.typingTimer = undefined;
    this.statusTimer = undefined;
    const messageId = this.messageId;
    this.messageId = undefined;
    if (!messageId) return;
    if (text) await this.context.api.editMessageText(this.chatId(), messageId, text,
      keyboard ? { reply_markup: keyboard } : {}).catch(() => undefined);
    else await this.context.api.deleteMessage(this.chatId(), messageId).catch(() => undefined);
  }
  async refresh(): Promise<boolean> {
    if (this.finished || !this.messageId) return false;
    await this.context.api.editMessageText(this.chatId(), this.messageId, this.statusText(),
      { reply_markup: this.statusKeyboard() }).catch(() => undefined);
    return true;
  }
  private statusText(): string {
    const now = this.now();
    const elapsed = this.duration(now - (this.startedAt ?? now));
    const liveness = !this.lastProgressAt
      ? "Бот на связи, ожидаю событие агента."
      : `Последнее событие агента: ${this.duration(now - this.lastProgressAt)} назад.`;
    return `Обрабатываю сообщение…\nСейчас: ${this.stage}.\nПрошло: ${elapsed}. ${liveness}`;
  }
  private duration(milliseconds: number): string {
    const seconds = Math.max(0, Math.floor(milliseconds / 1_000));
    const minutes = Math.floor(seconds / 60);
    const remainder = seconds % 60;
    return minutes ? `${minutes} мин ${remainder} с` : `${remainder} с`;
  }
  private eventStage(event: unknown): string | undefined {
    if (!event || typeof event !== "object" || !("type" in event) || typeof event.type !== "string") return undefined;
    if (event.type === "agent_start") return "Запускаю агента";
    if (event.type === "message_start" || event.type === "text_delta") return "Формирую ответ";
    if (event.type === "tool_execution_start") {
      const name = "toolName" in event && typeof event.toolName === "string" ? event.toolName
        : "name" in event && typeof event.name === "string" ? event.name : undefined;
      return name ? `Выполняю: ${name}` : "Выполняю инструмент";
    }
    if (event.type === "tool_execution_end" || event.type === "tool_result") return "Проверяю результат инструмента";
    if (event.type === "agent_end") return "Завершаю ответ";
    return undefined;
  }
  private statusKeyboard(): InlineKeyboard {
    if (!this.refreshable) return this.stopKeyboard();
    const label = `Этап: ${this.stage}`.slice(0, 64);
    return new InlineKeyboard().text(label, "status:stage").row()
      .text("Обновить", `status:refresh:${this.turnId}`).text("Stop", `queue:stop:${this.turnId}`);
  }
  private stopKeyboard(): InlineKeyboard {
    return new InlineKeyboard().text("Stop", `queue:stop:${this.turnId}`);
  }
  private async typing(): Promise<void> {
    await this.context.api.sendChatAction(this.chatId(), "typing",
      { message_thread_id: this.threadId }).catch(() => undefined);
  }
  private chatId(): string | number {
    if ("directApi" in this.context) return this.context.chatId;
    if (!this.context.chat) throw new Error("Processing indicator chat is unavailable");
    return this.context.chat.id;
  }
  private send(text: string, keyboard: InlineKeyboard) {
    if ("directApi" in this.context) return this.context.api.sendMessage(this.context.chatId, text,
      { message_thread_id: this.threadId, reply_markup: keyboard });
    return this.context.reply(text, { message_thread_id: this.threadId, reply_markup: keyboard });
  }
}
