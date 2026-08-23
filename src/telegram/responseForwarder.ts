import type { Api } from "grammy";
import type { SessionController } from "../application/sessionController.js";
import type { SessionRepository } from "../persistence/sessions.js";
import { telegramMarkdownChunks } from "./telegramMarkdown.js";

interface SessionResponse { sessionId: string; text?: string }
export function registerResponseForwarder(controller: SessionController, sessions: SessionRepository, api: Api,
  onError: (error: unknown) => void = () => undefined): void {
  controller.on("response", (event: SessionResponse) => {
    void forward(event, sessions, api).catch(onError);
  });
}
async function forward(event: SessionResponse, sessions: SessionRepository, api: Api): Promise<void> {
  const row = sessions.find(event.sessionId); if (!row) return;
  const text = event.text?.trim();
  if (!text) {
    await api.sendMessage(row.chatId, "Агент завершил обработку без текстового ответа.", { message_thread_id: row.threadId });
    return;
  }
  for (const chunk of telegramMarkdownChunks(text)) {
    await api.sendMessage(row.chatId, chunk.text, {
      message_thread_id: row.threadId,
      ...(chunk.entities.length ? { entities: chunk.entities } : {}),
    });
  }
}
