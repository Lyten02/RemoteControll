import { InputFile, type Context } from "grammy";
import QRCode from "qrcode";
import type { CollabService } from "../application/collabService.js";

export class ShareCommand {
  constructor(private readonly collab: CollabService) {}

  async execute(context: Context, action: string): Promise<unknown> {
    const threadId = context.message?.message_thread_id ?? context.callbackQuery?.message?.message_thread_id;
    if (!threadId) throw new Error("Публикация доступна только внутри топика.");
    const sessionId = `${context.chat!.id}:${threadId}`;
    if (action === "stop") {
      const stopped = await this.collab.stop(sessionId);
      return context.reply(stopped ? "Доступ к OMP Collab закрыт." : "Этот чат сейчас не опубликован.",
        { message_thread_id: threadId });
    }
    if (action) throw new Error("Использование: /share или /share stop");
    const links = await this.collab.share(sessionId);
    const png = await QRCode.toBuffer(links.webLink, { type: "png", width: 512, margin: 2, errorCorrectionLevel: "M" });
    const caption = ["OMP Collab — текущий живой чат", "", `Открыть в браузере: ${links.webLink}`,
      `Подключиться из OMP: omp join "${links.terminalLink}"`, "", "Ссылка даёт полный доступ к истории и отправке сообщений.",
      "Остановить доступ можно через меню текущей темы."].join("\n");
    return context.replyWithPhoto(new InputFile(png, "omp-collab-qr.png"), { caption, message_thread_id: threadId });
  }
}
