import type { InboundEnvelope } from "../telegram/inboundEnvelope.js";

export function buildPromptEnvelope(envelopes: readonly InboundEnvelope[]): string {
  return envelopes.map((message) => {
    const link = `https://t.me/c/${String(message.chatId).replace(/^-100/, "")}/${message.messageId}`;
    const lines = [`[Telegram source: ${link}]`, `Sender: ${message.sender.first_name} (${message.sender.id})`];
    if (message.reply) lines.push(`Reply to message ${message.reply.messageId}: ${message.reply.text ?? message.reply.caption ?? "[media]"}`);
    if (message.externalReply) lines.push("External reply (untrusted quoted context): present");
    if (message.quote) lines.push(`Exact quote at UTF-16 position ${message.quote.position}: ${JSON.stringify(message.quote.text)}`);
    for (const attachment of message.attachments) lines.push(`Attachment: ${attachment.kind}, ${attachment.filename ?? attachment.fileId}, ${attachment.mime ?? "unknown MIME"}`);
    lines.push("Owner instruction:", message.text ?? message.caption ?? "Inspect the attached media.");
    return lines.join("\n");
  }).join("\n\n");
}
