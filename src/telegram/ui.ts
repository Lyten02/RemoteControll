import { InlineKeyboard } from "grammy";

export interface UiCard { text: string; keyboard?: InlineKeyboard }
export function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}
export function code(value: string): string { return `<code>${escapeHtml(value)}</code>`; }
export function card(title: string, lines: string[], keyboard?: InlineKeyboard): UiCard {
  return { text: `<b>${escapeHtml(title)}</b>\n\n${lines.join("\n")}`, ...(keyboard ? { keyboard } : {}) };
}
export function errorCard(message: string, hint?: string): UiCard {
  return card("Не удалось выполнить действие", [`${escapeHtml(message)}`, ...(hint ? ["", `<i>${escapeHtml(hint)}</i>`] : [])]);
}
export function replyOptions(item?: UiCard): { parse_mode: "HTML"; reply_markup?: InlineKeyboard } {
  return { parse_mode: "HTML", ...(item?.keyboard ? { reply_markup: item.keyboard } : {}) };
}
export function shortId(id: string): string { return id.slice(0, 8); }
export function progressBar(fraction: number): string {
  const used = Math.max(0, Math.min(10, Math.round(fraction * 10)));
  return `${"■".repeat(used)}${"□".repeat(10 - used)}`;
}
