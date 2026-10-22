import { extname, isAbsolute, resolve } from "node:path";
import { InputFile, type Api } from "grammy";
import { z } from "zod";
import { validateOutbound } from "./mediaPolicy.js";

const requestSchema = z.object({ operation: z.literal("send_media"), path: z.string().min(1),
  caption: z.string().max(1024).optional(), mimeType: z.string().optional() });
const mimeByExtension: Record<string, string> = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png",
  ".webp": "image/webp", ".gif": "image/gif", ".mp4": "video/mp4", ".mp3": "audio/mpeg", ".ogg": "audio/ogg" };
export class OutboundAttachmentSender {
  constructor(private readonly api: Api, private readonly maxBytes = 50 * 1024 * 1024) {}
  async send(input: unknown, cwd: string, chatId: string, threadId: number | null): Promise<string> {
    const request = requestSchema.parse(input); const path = isAbsolute(request.path) ? request.path : resolve(cwd, request.path);
    const mime = request.mimeType ?? mimeByExtension[extname(path).toLowerCase()];
    const file = await validateOutbound(path, [cwd], mime);
    if (file.size > this.maxBytes) throw new Error("Outbound attachment exceeds size limit");
    const topic = threadId === null ? {} : { message_thread_id: threadId };
    const options = { ...topic, ...(request.caption ? { caption: request.caption } : {}) };
    const inputFile = new InputFile(file.path);
    try {
      if (file.method === "sendPhoto") await this.api.sendPhoto(chatId, inputFile, options);
      else if (file.method === "sendAnimation") await this.api.sendAnimation(chatId, inputFile, options);
      else if (file.method === "sendVideo") await this.api.sendVideo(chatId, inputFile, options);
      else if (file.method === "sendAudio") await this.api.sendAudio(chatId, inputFile, options);
      else if (file.method === "sendVoice") await this.api.sendVoice(chatId, inputFile, options);
      else if (file.method === "sendSticker") await this.api.sendSticker(chatId, inputFile, topic);
      else await this.api.sendDocument(chatId, inputFile, options);
    } catch { throw new Error("Telegram attachment send failed"); }
    return `Attached ${file.path} (${file.size} bytes, sha256 ${file.sha256})`;
  }
}
