import type { Api } from "grammy";
import type { TurnStatistics } from "../application/sessionTurn.js";
import type { SessionController } from "../application/sessionController.js";
import type { SessionRepository } from "../persistence/sessions.js";
import { telegramMarkdownChunks, telegramPlainTextChunks } from "./telegramMarkdown.js";

interface SessionResponse { sessionId: string; text?: string; error?: unknown; statistics?: TurnStatistics;
  attachmentFailure?: boolean }
const integer = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 });
const decimal = new Intl.NumberFormat("ru-RU", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

function finiteNonNegative(value: number | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function duration(milliseconds: number): string {
  const seconds = milliseconds / 1_000;
  if (seconds < 60) return `${seconds < 10 ? decimal.format(seconds) : integer.format(seconds)} с`;
  const wholeSeconds = Math.round(seconds);
  const hours = Math.floor(wholeSeconds / 3_600);
  const minutes = Math.floor((wholeSeconds % 3_600) / 60);
  const remainder = wholeSeconds % 60;
  return hours > 0
    ? `${hours} ч ${minutes} мин ${remainder} с`
    : `${minutes} мин ${remainder} с`;
}

function contextLine(statistics: TurnStatistics): string | undefined {
  const context = statistics.contextUsage;
  if (!context || !finiteNonNegative(context.tokens) || !finiteNonNegative(context.contextWindow) ||
    context.contextWindow === 0) return undefined;
  const remaining = Math.max(0, context.contextWindow - context.tokens);
  const remainingPercent = Math.round(remaining / context.contextWindow * 100);
  return `Контекст: осталось ${integer.format(remaining)} из ${integer.format(context.contextWindow)} токенов ` +
    `(${remainingPercent}%)`;
}

function taskLine(statistics: TurnStatistics): string | undefined {
  const tokens = statistics.tokens;
  if (!tokens || !finiteNonNegative(tokens.total)) {
    return finiteNonNegative(statistics.toolCalls)
      ? `Инструментов: ${integer.format(statistics.toolCalls)}` : undefined;
  }
  const details = [
    finiteNonNegative(tokens.input) ? `вход ${integer.format(tokens.input)}` : undefined,
    finiteNonNegative(tokens.output) ? `выход ${integer.format(tokens.output)}` : undefined,
    finiteNonNegative(tokens.reasoning) && tokens.reasoning > 0
      ? `рассуждение ${integer.format(tokens.reasoning)}` : undefined,
  ].filter((item): item is string => item !== undefined);
  const tools = finiteNonNegative(statistics.toolCalls)
    ? `; инструментов: ${integer.format(statistics.toolCalls)}` : "";
  return `Задача: ${integer.format(tokens.total)} токенов${details.length ? ` (${details.join(", ")})` : ""}${tools}`;
}

function extrasLine(statistics: TurnStatistics): string | undefined {
  const extras = [
    finiteNonNegative(statistics.tokensPerSecond) && statistics.tokensPerSecond > 0
      ? `скорость: ${decimal.format(statistics.tokensPerSecond)} ток/с` : undefined,
    finiteNonNegative(statistics.cost) && statistics.cost > 0 ? `стоимость: $${statistics.cost.toFixed(4)}` : undefined,
    finiteNonNegative(statistics.premiumRequests) && statistics.premiumRequests > 0
      ? `premium-запросов: ${integer.format(statistics.premiumRequests)}` : undefined,
  ].filter((item): item is string => item !== undefined);
  return extras.length ? extras.join("; ") : undefined;
}

function withStatistics(text: string, statistics: TurnStatistics | undefined): string {
  if (!statistics || !finiteNonNegative(statistics.elapsedMs)) return text;
  const lines = [
    "Статистика", contextLine(statistics), `Время: ${duration(statistics.elapsedMs)}`,
    taskLine(statistics), extrasLine(statistics),
  ].filter((item): item is string => item !== undefined);
  return `${text.trim()}\n\n──────────\n${lines.join("\n")}`;
}
export function registerResponseForwarder(controller: SessionController, sessions: SessionRepository, api: Api,
  onError: (error: unknown) => void = () => undefined): void {
  const deliver = (event: SessionResponse): void => { void forward(event, sessions, api).catch(onError); };
  controller.on("response", deliver);
  controller.on("responseError", deliver);
  controller.on("attachmentDeliveryError", (event: SessionResponse) =>
    deliver({ ...event, attachmentFailure: true }));
}

function errorDetails(error: unknown, seen = new Set<object>()): string {
  if (error instanceof Error) {
    if (seen.has(error)) return "[циклическая ссылка в ошибке]";
    seen.add(error);
    const details = error.stack?.trim() || `${error.name}: ${error.message}`;
    return error.cause === undefined ? details : `${details}\n\nПричина:\n${errorDetails(error.cause, seen)}`;
  }
  if (error && typeof error === "object") {
    if (seen.has(error)) return "[циклическая ссылка в ошибке]";
    seen.add(error);
    const value = error as Record<string, unknown>;
    const message = [value.errorMessage, value.message].find((item) => typeof item === "string" && item.trim()) as string | undefined;
    const stack = [value.errorStack, value.stack].find((item) => typeof item === "string" && item.trim()) as string | undefined;
    const metadata = [
      typeof value.status === "string" || typeof value.status === "number" ? `Статус: ${value.status}` : undefined,
      typeof value.id === "string" || typeof value.id === "number" ? `ID ошибки: ${value.id}` : undefined,
    ].filter((item): item is string => item !== undefined);
    const parts = [
      message?.trim(),
      ...metadata,
      stack ? `Стек вызовов:\n${stack.trim()}` : undefined,
      value.cause !== undefined ? `Причина:\n${errorDetails(value.cause, seen)}` : undefined,
    ].filter((item): item is string => item !== undefined && item.length > 0);
    if (parts.length) return parts.join("\n\n");
    try { return JSON.stringify(error, null, 2) ?? "[пустой объект ошибки]"; }
    catch { return "[не удалось сериализовать объект ошибки]"; }
  }
  return String(error);
}

async function forward(event: SessionResponse, sessions: SessionRepository, api: Api): Promise<void> {
  const row = sessions.find(event.sessionId); if (!row) return;
  const topic = row.threadId === null ? {} : { message_thread_id: row.threadId };
  if ("error" in event) {
    const text = `${event.attachmentFailure ? "Не удалось отправить вложение" : "Ошибка OMP"}\n\n${errorDetails(event.error)}`;
    for (const chunk of telegramPlainTextChunks(text)) {
      await api.sendMessage(row.chatId, chunk, topic);
    }
    return;
  }
  const text = event.text?.trim();
  const finalText = withStatistics(text || "Агент завершил обработку без текстового ответа.", event.statistics);
  for (const chunk of telegramMarkdownChunks(finalText)) {
    await api.sendMessage(row.chatId, chunk.text, {
      ...topic,
      ...(chunk.entities.length ? { entities: chunk.entities } : {}),
    });
  }
}
