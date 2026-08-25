import type { MessageEntity } from "grammy/types";

export interface FormattedTelegramText { text: string; entities: MessageEntity[] }
type StyleType = "bold" | "italic" | "strikethrough";

function safeLink(value: string): boolean {
  try { return ["http:", "https:", "tg:", "mailto:"].includes(new URL(value).protocol); }
  catch { return false; }
}
function shifted(entity: MessageEntity, offset: number): MessageEntity {
  return { ...entity, offset: entity.offset + offset };
}
type InlineToken =
  | { consumed: number; text: string; type?: undefined }
  | { consumed: number; text: string; type: StyleType | "code" }
  | { consumed: number; text: string; type: "text_link"; url: string };
function styleToken(value: string, index: number): InlineToken | undefined {
  const styles: ReadonlyArray<readonly [string, StyleType]> = [
    ["**", "bold"], ["__", "bold"], ["~~", "strikethrough"], ["*", "italic"], ["_", "italic"],
  ];
  for (const [marker, type] of styles) {
    if (!value.startsWith(marker, index)) continue;
    const previous = value[index - 1];
    if (marker.length === 1 && previous && /[\p{L}\p{N}]/u.test(previous)) continue;
    const end = value.indexOf(marker, index + marker.length); const next = value[end + marker.length];
    if (end <= index + marker.length || (marker.length === 1 && next && /[\p{L}\p{N}]/u.test(next))) continue;
    return { consumed: end + marker.length - index,
      text: inline(value.slice(index + marker.length, end)).text, type };
  }
  return undefined;
}
function inlineToken(value: string, index: number): InlineToken | undefined {
  if (value[index] === "\\" && index + 1 < value.length) return { consumed: 2, text: value[index + 1] ?? "" };
  if (value[index] === "`") {
    const end = value.indexOf("`", index + 1);
    if (end > index + 1) return { consumed: end + 1 - index, text: value.slice(index + 1, end), type: "code" };
  }
  if (value[index] === "[") {
    const match = /^\[([^\]\n]+)]\(([^)\s]+)\)/.exec(value.slice(index));
    if (match?.[1] && match[2] && safeLink(match[2])) {
      return { consumed: match[0].length, text: match[1], type: "text_link", url: match[2] };
    }
  }
  return styleToken(value, index);
}
function inline(value: string): FormattedTelegramText {
  let text = ""; const entities: MessageEntity[] = [];
  for (let index = 0; index < value.length;) {
    const token = inlineToken(value, index);
    if (!token) { text += value[index]; index += 1; continue; }
    const offset = text.length; text += token.text;
    if (token.type === "text_link") {
      entities.push({ type: token.type, offset, length: token.text.length, url: token.url });
    } else if (token.type === "bold" || token.type === "italic" || token.type === "strikethrough" ||
      token.type === "code") {
      entities.push({ type: token.type, offset, length: token.text.length });
    }
    index += token.consumed;
  }
  return { text, entities };
}
function appendLine(target: FormattedTelegramText, line: string, entityType?: "bold" | "blockquote"): void {
  if (target.text) target.text += "\n";
  const offset = target.text.length; const parsed = inline(line);
  target.text += parsed.text;
  if (entityType && parsed.text) target.entities.push({ type: entityType, offset, length: parsed.text.length });
  else target.entities.push(...parsed.entities.map((item) => shifted(item, offset)));
}
export function formatTelegramMarkdown(source: string): FormattedTelegramText {
  const result: FormattedTelegramText = { text: "", entities: [] };
  let language: string | undefined; let codeLines: string[] | undefined;
  const flushCode = (): void => {
    if (!codeLines) return;
    if (result.text) result.text += "\n";
    const offset = result.text.length; const code = codeLines.join("\n"); result.text += code;
    if (code) result.entities.push({ type: "pre", offset, length: code.length, ...(language ? { language } : {}) });
    codeLines = undefined; language = undefined;
  };
  for (const original of source.split("\n")) {
    const fence = /^```([\w+-]*)\s*$/.exec(original);
    if (fence) {
      if (codeLines) flushCode(); else { codeLines = []; language = fence[1] || undefined; }
      continue;
    }
    if (codeLines) { codeLines.push(original); continue; }
    const heading = /^\s{0,3}#{1,6}\s+(.+)$/.exec(original);
    if (heading?.[1]) { appendLine(result, heading[1], "bold"); continue; }
    const quote = /^\s*>\s?(.*)$/.exec(original);
    if (quote) { appendLine(result, quote[1] ?? "", "blockquote"); continue; }
    const bullet = /^(\s*)[-+*]\s+(.+)$/.exec(original);
    appendLine(result, bullet ? `${bullet[1]}• ${bullet[2]}` : original);
  }
  flushCode();
  result.entities.sort((a, b) => a.offset - b.offset || b.length - a.length);
  return result;
}
function cutAt(text: string, start: number, limit: number): number {
  let end = Math.min(start + limit, text.length);
  if (end < text.length) {
    const newline = text.lastIndexOf("\n", end - 1); const space = text.lastIndexOf(" ", end - 1);
    const preferred = Math.max(newline, space);
    if (preferred >= start + Math.floor(limit / 2)) end = preferred + 1;
  }
  const last = text.charCodeAt(end - 1);
  if (last >= 0xD800 && last <= 0xDBFF) end = end - start === 1 ? end + 1 : end - 1;
  return end;
}
export function telegramMarkdownChunks(source: string, limit = 4096): FormattedTelegramText[] {
  if (limit < 1) throw new RangeError("Telegram chunk limit must be positive");
  const formatted = formatTelegramMarkdown(source); const chunks: FormattedTelegramText[] = [];
  for (let start = 0; start < formatted.text.length;) {
    const end = cutAt(formatted.text, start, limit);
    const entities = formatted.entities.flatMap((entity): MessageEntity[] => {
      const from = Math.max(entity.offset, start); const to = Math.min(entity.offset + entity.length, end);
      return to > from ? [{ ...entity, offset: from - start, length: to - from }] : [];
    });
    chunks.push({ text: formatted.text.slice(start, end), entities }); start = end;
  }
  return chunks;
}

export function telegramPlainTextChunks(source: string, limit = 4096): string[] {
  if (limit < 1) throw new RangeError("Telegram chunk limit must be positive");
  const chunks: string[] = [];
  for (let start = 0; start < source.length;) {
    const end = cutAt(source, start, limit);
    chunks.push(source.slice(start, end)); start = end;
  }
  return chunks;
}
