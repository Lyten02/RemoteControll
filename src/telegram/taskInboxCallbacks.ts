import type { Bot, Context, NextFunction } from "grammy";

export interface TaskInboxCallbackHandlers {
  filter(context: Context, filter: string, page: number): Promise<void>;
  openParse(context: Context): Promise<void>;
  beginParse(context: Context, paragraphs: boolean): Promise<void>;
  batch(context: Context, action: string, batchId: string): Promise<void>;
  task(context: Context, action: string, taskId: string): Promise<void>;
  chooseProject(context: Context, taskId: string, page: number): Promise<void>;
  searchProject(context: Context, taskId: string): Promise<void>;
  assignProject(context: Context, taskId: string, projectId: string): Promise<void>;
  queue(context: Context, page: number): Promise<void>;
  reorder(context: Context): Promise<void>;
  cancelRunning(context: Context, taskId: string): Promise<void>;
  consume(context: Context, next: NextFunction): Promise<void>;
}

export function registerTaskInboxCallbacks(bot: Bot, handlers: TaskInboxCallbackHandlers): void {
  bot.callbackQuery(/^inbox:filter:(unassigned|queued|failed|completed)(?::(\d+))?$/, async (context) => {
    await context.answerCallbackQuery().catch(() => undefined); await handlers.filter(context, context.match[1]!, Number(context.match[2] ?? 0));
  });
  bot.callbackQuery("inbox:add", async (context) => {
    await context.answerCallbackQuery().catch(() => undefined); await handlers.openParse(context);
  });
  bot.callbackQuery(/^tasks:parse:(list|paragraphs)$/, async (context) => {
    await context.answerCallbackQuery().catch(() => undefined); await handlers.beginParse(context, context.match[1] === "paragraphs");
  });
  bot.callbackQuery(/^batch:(enqueue|distribute|new|cancel):([a-f0-9]{12})$/, async (context) => {
    await context.answerCallbackQuery().catch(() => undefined); await handlers.batch(context, context.match[1]!, context.match[2]!);
  });
  bot.callbackQuery(/^task:(general|topic|new|fork|defer|cancel|retry):([a-f0-9]{12})$/, async (context) => {
    await context.answerCallbackQuery().catch(() => undefined); await handlers.task(context, context.match[1]!, context.match[2]!);
  });
  bot.callbackQuery(/^task:open:([a-f0-9]{12})$/, async (context) => {
    await context.answerCallbackQuery().catch(() => undefined); await handlers.task(context, "open", context.match[1]!);
  });
  bot.callbackQuery(/^task:choose:([a-f0-9]{12})$/, async (context) => {
    await context.answerCallbackQuery().catch(() => undefined); await handlers.chooseProject(context, context.match[1]!, 0);
  });
  bot.callbackQuery(/^task:projects:([a-f0-9]{12}):(\d+)$/, async (context) => {
    await context.answerCallbackQuery().catch(() => undefined); await handlers.chooseProject(context, context.match[1]!, Number(context.match[2]));
  });
  bot.callbackQuery(/^task:project-search:([a-f0-9]{12})$/, async (context) => {
    await context.answerCallbackQuery().catch(() => undefined); await handlers.searchProject(context, context.match[1]!);
  });
  bot.callbackQuery(/^task:project:([a-f0-9]{12}):(.+)$/, async (context) => {
    await context.answerCallbackQuery().catch(() => undefined); await handlers.assignProject(context, context.match[1]!, context.match[2]!);
  });
  bot.callbackQuery(/^queue:(?:refresh|page(?::(\d+)))$/, async (context) => {
    await context.answerCallbackQuery().catch(() => undefined); await handlers.queue(context, Number(context.match[1] ?? 0));
  });
  bot.callbackQuery("queue:reorder", async (context) => {
    await context.answerCallbackQuery().catch(() => undefined); await handlers.reorder(context);
  });
  bot.callbackQuery(/^queue:cancel:([a-f0-9]{12})$/, async (context) => {
    await context.answerCallbackQuery().catch(() => undefined); await handlers.cancelRunning(context, context.match[1]!);
  });
  bot.on("message:text", (context, next) => handlers.consume(context, next));
}
