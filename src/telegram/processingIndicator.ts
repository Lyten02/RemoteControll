import { InlineKeyboard, type Api, type Context } from "grammy";
export interface ProcessingIndicatorTarget { directApi: true; api: Api; chatId: string | number }

const MIN_EDIT_INTERVAL_MS = 1_500;

export class ProcessingIndicator {
  private typingTimer: NodeJS.Timeout | undefined; private statusTimer: NodeJS.Timeout | undefined;
  private pendingTimer: NodeJS.Timeout | undefined; private messageId: number | undefined;
  private startedAt?: number; private lastProgressAt?: number;
  private stage = "Ожидаю первый ответ агента"; private finished = false; private turnId = "";
  private inFlight = false; private pendingRefresh = false; private lastEditedAt = 0;
  private lastRenderedText = ""; private readonly minIntervalMs: number;
  constructor(private readonly context: Context | ProcessingIndicatorTarget, private readonly threadId: number | null,
    private readonly statusEditIntervalMs = 5_000, private readonly now = Date.now,
    private readonly refreshable = true) {
    this.minIntervalMs = Math.min(statusEditIntervalMs, MIN_EDIT_INTERVAL_MS);
  }
  turn(id: string): void { this.turnId = id; }
  async start(): Promise<void> {
    this.startedAt = this.now(); await this.typing();
    const keyboard = this.statusKeyboard(); const text = this.statusText();
    const message = await this.send(text, keyboard);
    this.messageId = message.message_id; this.lastEditedAt = this.now(); this.lastRenderedText = text;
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
    const keyboard = this.stopKeyboard().text("Удалить из очереди", `queue:delete:${queueId}`);
    await this.finish("Сообщение добавлено в очередь.", keyboard);
  }
  async finish(text?: string, keyboard?: InlineKeyboard): Promise<void> {
    this.finished = true; this.pendingRefresh = false;
    if (this.typingTimer) clearInterval(this.typingTimer); if (this.statusTimer) clearInterval(this.statusTimer);
    if (this.pendingTimer) clearTimeout(this.pendingTimer);
    this.typingTimer = undefined; this.statusTimer = undefined; this.pendingTimer = undefined;
    const messageId = this.messageId; this.messageId = undefined; if (!messageId) return;
    if (text) await this.context.api.editMessageText(this.chatId(), messageId, text,
      keyboard ? { reply_markup: keyboard } : {}).catch(() => undefined);
    else await this.context.api.deleteMessage(this.chatId(), messageId).catch(() => undefined);
  }
  async refresh(): Promise<boolean> {
    if (this.finished || !this.messageId) return false;
    if (this.inFlight) { this.pendingRefresh = true; return false; }
    const now = this.now(); const elapsed = now - this.lastEditedAt;
    if (elapsed < this.minIntervalMs) {
      this.pendingRefresh = true; this.schedulePending(this.minIntervalMs - elapsed); return false;
    }
    return this.performEdit();
  }
  private schedulePending(delayMs: number): void {
    if (this.pendingTimer || this.finished) return;
    this.pendingTimer = setTimeout(() => {
      this.pendingTimer = undefined;
      if (this.finished || !this.messageId) return;
      if (this.pendingRefresh) { this.pendingRefresh = false; void this.refresh(); }
    }, Math.max(0, delayMs));
  }
  private async performEdit(): Promise<boolean> {
    if (this.finished || !this.messageId || this.inFlight) return false;
    this.inFlight = true; this.pendingRefresh = false;
    const text = this.statusText(); const keyboard = this.statusKeyboard();
    try {
      if (text !== this.lastRenderedText) {
        await this.context.api.editMessageText(this.chatId(), this.messageId, text,
          { reply_markup: keyboard }).catch(() => undefined);
        this.lastRenderedText = text; this.lastEditedAt = this.now();
      }
      return true;
    } finally {
      this.inFlight = false;
      if (this.pendingRefresh && !this.finished) this.schedulePending(this.minIntervalMs);
    }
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
      .text("Обновить", `status:refresh:${this.turnId}`).text("Остановить ответ", `queue:stop:${this.turnId}`);
  }
  private stopKeyboard(): InlineKeyboard {
    return new InlineKeyboard().text("Остановить ответ", `queue:stop:${this.turnId}`);
  }
  private async typing(): Promise<void> {
    const topic = this.threadId === null ? {} : { message_thread_id: this.threadId };
    await this.context.api.sendChatAction(this.chatId(), "typing", topic).catch(() => undefined);
  }
  private chatId(): string | number {
    if ("directApi" in this.context) return this.context.chatId;
    if (!this.context.chat) throw new Error("Processing indicator chat is unavailable");
    return this.context.chat.id;
  }
  private send(text: string, keyboard: InlineKeyboard) {
    const options = { ...(this.threadId === null ? {} : { message_thread_id: this.threadId }),
      reply_markup: keyboard };
    if ("directApi" in this.context) return this.context.api.sendMessage(this.context.chatId, text, options);
    return this.context.reply(text, options);
  }
}
