import type { SessionController } from "../application/sessionController.js";
import type { SessionRepository } from "../persistence/sessions.js";
import type { TopicFactory } from "./commandService.js";
import type { TopicVisualStatus } from "./topicStatus.js";

export function registerTopicStatusForwarder(controller: Pick<SessionController, "on">,
  sessions: Pick<SessionRepository, "find">, topics: Pick<TopicFactory, "status">,
  onError: (error: unknown, sessionId: string, status: TopicVisualStatus) => void = () => undefined): void {
  const update = (status: TopicVisualStatus) => (payload: unknown): void => {
    if (!payload || typeof payload !== "object" || !("sessionId" in payload) || typeof payload.sessionId !== "string") return;
    const row = sessions.find(payload.sessionId);
    if (!row || row.threadId === null) return;
    void topics.status(row.threadId, status).catch((error) => onError(error, row.id, status));
  };
  controller.on("turnStarted", update("running"));
  controller.on("response", (payload: unknown) =>
    update(payload && typeof payload === "object" && "error" in payload ? "failed" : "completed")(payload));
  controller.on("responseError", update("failed"));
}
