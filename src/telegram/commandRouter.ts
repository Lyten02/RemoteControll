import { InputFile, type Context } from "grammy";
import type { CommandService } from "./commandService.js";
import type { LifecycleCommands } from "./lifecycleCommands.js";
import type { DiagnosticCommands } from "./diagnosticCommands.js";
import type { ShareCommand } from "./shareCommand.js";
import type { HotReloadService } from "../application/hotReload.js";
import { card, errorCard, replyOptions, type UiCard } from "./ui.js";
import type { ExportFormat } from "../application/sessionExport.js";

function args(context: Context): string { return context.match?.toString().trim() ?? ""; }
async function send(context: Context, item: UiCard): Promise<unknown> { return context.reply(item.text, replyOptions(item)); }
function required(value: string, usage: string): string { if (!value) throw new Error(`Укажите значение. Пример: ${usage}`); return value; }
export function registerCommands(context: { command(name: string, handler: (ctx: Context) => Promise<unknown>): unknown },
  commands: CommandService, lifecycle: LifecycleCommands, diagnostics: DiagnosticCommands, share: ShareCommand,
  hotReload: HotReloadService): void {
  const safe = (handler: (ctx: Context) => Promise<unknown>) => async (ctx: Context) => {
    try { await handler(ctx); } catch (error) { await send(ctx, errorCard(error instanceof Error ? error.message : String(error), "Используйте /help, чтобы увидеть примеры.")); }
  };
  context.command("start", safe((ctx) => send(ctx, commands.help())));
  context.command("help", safe((ctx) => send(ctx, commands.help())));
  context.command("projects", safe((ctx) => send(ctx, commands.projectsList())));
  context.command("create", safe(async (ctx) => send(ctx, await commands.create(required(args(ctx), "/create E:/Agents/MyProject")))));
  context.command("open", safe(async (ctx) => send(ctx, await commands.open(required(args(ctx), "/open E:/Agents/MyProject")))));
  context.command("clone", safe(async (ctx) => { const match = args(ctx).match(/^(\S+)\s+(.+)$/); if (!match) throw new Error("Укажите URL и папку. Пример: /clone https://github.com/org/repo E:/Agents/repo"); await send(ctx, await commands.clone(match[1]!, match[2]!)); }));
  context.command("newchat", safe(async (ctx) => { const [project, ...title] = args(ctx).split(/\s+/); if (!project) return send(ctx, commands.projectsList()); await send(ctx, await commands.newChat(project, title.join(" ") || "OMP chat")); }));
  context.command("resume", safe(async (ctx) => send(ctx, card("Сессия", [await lifecycle.resume(BigInt(ctx.chat!.id), ctx.message?.message_thread_id)]))));
  context.command("reset", safe(async (ctx) => send(ctx, card("Новый контекст", [await lifecycle.reset(BigInt(ctx.chat!.id), ctx.message?.message_thread_id)]))));
  context.command("clear", safe(async (ctx) => {
    const result = await lifecycle.clear(BigInt(ctx.chat!.id), ctx.message?.message_thread_id);
    const suffix = result.sessionId ? ` Новая сессия: ${result.sessionId.slice(0, 12)}` :
      " Новый контекст будет создан при первом запросе.";
    await ctx.api.sendMessage(ctx.chat!.id, `Чат и контекст очищены.${suffix}`,
      { message_thread_id: result.threadId });
  }));
  context.command("stop", safe(async (ctx) => { await lifecycle.stop(BigInt(ctx.chat!.id), ctx.message?.message_thread_id); }));
  context.command("stop_all", safe(async (ctx) => {
    if (ctx.message?.message_thread_id) throw new Error("Команда /stop_all доступна только в главном чате группы, не внутри топика.");
    const result = await lifecycle.stopAll(BigInt(ctx.chat!.id));
    await ctx.api.sendMessage(ctx.chat!.id, `Удалено OMP-топиков: ${result.deleted}. Ошибок: ${result.failed}.`);
  }));
  context.command("archive", safe(async (ctx) => { await lifecycle.archive(BigInt(ctx.chat!.id), ctx.message?.message_thread_id); }));
  context.command("share", safe((ctx) => share.execute(ctx, args(ctx))));
  context.command("status", safe(async (ctx) => send(ctx, await diagnostics.status(BigInt(ctx.chat!.id)))));
  context.command("models", safe(async (ctx) => send(ctx, await diagnostics.models())));
  context.command("usage", safe(async (ctx) => send(ctx, await diagnostics.usage())));
  context.command("stats", safe(async (ctx) => send(ctx, await diagnostics.stats())));
  context.command("update", safe(async (ctx) => send(ctx, await diagnostics.update())));
  context.command("hot_reload", safe(async (ctx) => {
    await send(ctx, card("Hot reload", ["Собираю актуальную версию. При ошибке текущий бот продолжит работу."]));
    await hotReload.build();
    await send(ctx, card("Hot reload", ["Сборка готова. Перезапускаю daemon…"]));
    hotReload.restart();
  }));
  context.command("doctor", safe(async (ctx) => {
    const chat = await ctx.api.getChat(ctx.chat!.id); const forum = chat.type === "supergroup" && Boolean(chat.is_forum);
    await send(ctx, await diagnostics.doctor(chat.type, forum));
  }));
  context.command("export", safe(async (ctx) => {
    const requested = args(ctx).toLowerCase(); const aliases: Record<string, ExportFormat> = { "": "html", html: "html", json: "json", md: "markdown", markdown: "markdown" };
    const format = aliases[requested]; if (!format) throw new Error("Формат экспорта: html, json или markdown");
    const result = await diagnostics.export(BigInt(ctx.chat!.id), ctx.message?.message_thread_id, format);
    await ctx.api.sendDocument(ctx.chat!.id, new InputFile(result.path, result.filename), {
      ...(ctx.message?.message_thread_id ? { message_thread_id: ctx.message.message_thread_id } : {}),
      caption: `Экспорт OMP · ${result.format}`,
    });
  }));
}
