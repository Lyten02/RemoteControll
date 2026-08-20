import type { Api } from "grammy";
import type { SessionController } from "../application/sessionController.js";
import type { SessionRepository } from "../persistence/sessions.js";
import { splitTelegramText } from "./textSplitter.js";

interface SessionResponse { sessionId: string; text?: string }
export function registerResponseForwarder(controller: SessionController, sessions: SessionRepository, api: Api): void {
  controller.on("response", (event: SessionResponse) => {
    void forward(event, sessions, api);
  });
}
async function forward(event: SessionResponse, sessions: SessionRepository, api: Api): Promise<void> {
  const row = sessions.find(event.sessionId); if (!row) return;
  const text = event.text?.trim();
  if (!text) {
    await api.sendMessage(row.chatId, "Агент завершил обработку без текстового ответа.", { message_thread_id: row.threadId });
    return;
  }
  for (const chunk of splitTelegramText(text)) {
    await api.sendMessage(row.chatId, chunk, { message_thread_id: row.threadId });
  }
}
