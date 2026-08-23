import { readFile } from "node:fs/promises";
import type { PromptContent } from "../omp/rpcTypes.js";
import { resolveAllowedExistingPath } from "../security/pathPolicy.js";
import type { InboundEnvelope } from "../telegram/inboundEnvelope.js";

const TELEGRAM_RESPONSE_FORMAT = [
  "Response format: write Telegram-friendly Markdown with short paragraphs and flat lists.",
  "Use only **bold**, *italic*, ~~strikethrough~~, `inline code`, fenced code blocks, and safe links.",
  "Do not use Markdown tables, raw HTML, nested formatting or lists, or decorative heading syntax.",
].join(" ");

export function buildPromptEnvelope(envelopes: readonly InboundEnvelope[]): string {
  const messages = envelopes.map((message) => {
    const link = `https://t.me/c/${String(message.chatId).replace(/^-100/, "")}/${message.messageId}`;
    const lines = [`[Telegram source: ${link}]`, `Sender: ${message.sender.first_name} (${message.sender.id})`];
    if (message.reply) lines.push(`Reply to message ${message.reply.messageId}: ${message.reply.text ?? message.reply.caption ?? "[media]"}`);
    if (message.externalReply) lines.push("External reply (untrusted quoted context): present");
    if (message.quote) lines.push(`Exact quote at UTF-16 position ${message.quote.position}: ${JSON.stringify(message.quote.text)}`);
    for (const attachment of message.attachments) lines.push(`Attachment: ${attachment.kind}, ${attachment.filename ?? attachment.fileId}, ${attachment.mime ?? "unknown MIME"}`);
    lines.push("Owner instruction:", message.text ?? message.caption ?? "Inspect the attached media.");
    return lines.join("\n");
  }).join("\n\n");
  return `${messages}\n\n${TELEGRAM_RESPONSE_FORMAT}`;
}
export function buildScheduledPrompt(prompt: string, taskName: string): string {
  return `[Scheduled task: ${taskName}]\nOwner instruction:\n${prompt}\n\n${TELEGRAM_RESPONSE_FORMAT}`;
}
export async function buildPromptContent(envelopes: readonly InboundEnvelope[], cwd: string): Promise<PromptContent[]> {
  const paths: string[] = []; const images: PromptContent[] = [];
  for (const envelope of envelopes) for (const attachment of envelope.attachments) {
    if (!attachment.localPath) continue;
    const path = await resolveAllowedExistingPath(attachment.localPath, [cwd]); paths.push(path);
    if (attachment.mime?.startsWith("image/"))
      images.push({ type: "image", data: (await readFile(path)).toString("base64"), mimeType: attachment.mime });
  }
  const suffix = paths.length ? `\n\nCanonical attachment paths:\n${paths.join("\n")}` : "";
  return [`${buildPromptEnvelope(envelopes)}${suffix}`, ...images];
}
