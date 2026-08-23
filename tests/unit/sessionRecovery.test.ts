import { notifyInterruptedSessions } from "../../src/application/sessionRecovery.js";
import type { TopicSessionRecord } from "../../src/persistence/sessions.js";

const base: TopicSessionRecord = {
  id: "first", chatId: "-1", threadId: 10, projectId: "project", sessionId: "agent-session",
  sessionFile: "session.jsonl", title: "Topic", state: "resumable", model: null,
  thinking: "medium", maxTime: 1_000, childPid: null, processStartedAt: null,
  processSessionIdentity: null, processExecutable: null, daemonInstanceId: null,
  lastActivity: 1, lastError: "Daemon shutdown",
};

it("notifies each interrupted topic and consumes only delivered notices", async () => {
  const rows = [base, { ...base, id: "second", chatId: "-2", threadId: 20 }];
  const clearInterruption = jest.fn();
  const sessions = { interrupted: () => rows, clearInterruption };
  const sendMessage = jest.fn()
    .mockRejectedValueOnce(new Error("topic unavailable"))
    .mockResolvedValueOnce({ message_id: 1 });

  await notifyInterruptedSessions(sessions as never, { sendMessage } as never);

  expect(sendMessage).toHaveBeenNthCalledWith(1, "-1",
    expect.stringContaining("continue"), { message_thread_id: 10 });
  expect(sendMessage).toHaveBeenNthCalledWith(2, "-2",
    expect.stringContaining("continue"), { message_thread_id: 20 });
  expect(clearInterruption).toHaveBeenCalledTimes(1);
  expect(clearInterruption).toHaveBeenCalledWith("second");
});
