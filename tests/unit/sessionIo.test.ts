import { EventEmitter } from "node:events";
import { configureSessionPort } from "../../src/application/sessionIo.js";
import type { OmpSessionPort } from "../../src/omp/port.js";
import type { TopicSessionRecord } from "../../src/persistence/sessions.js";

const record: TopicSessionRecord = {
  id: "session-1",
  chatId: "100",
  threadId: 1,
  channelKind: "topic",
  projectId: "p1",
  sessionId: null,
  sessionFile: null,
  title: "Test Topic",
  state: "starting",
  model: null,
  thinking: "medium",
  agentRole: "default",
  maxTime: 10_000,
  childPid: null,
  createdAt: 1,
  processStartedAt: null,
  processSessionIdentity: null,
  processExecutable: null,
  daemonInstanceId: null,
  lastActivity: 1,
  lastError: null,
};

it("does not emit response on non-terminal agent_end, emitting intermediateOutput instead", () => {
  const port = new EventEmitter() as unknown as OmpSessionPort;
  const emitted: Array<{ event: string; payload: unknown }> = [];
  const emit = (event: string, payload: unknown) => {
    emitted.push({ event, payload });
    return true;
  };

  configureSessionPort(port, record, "C:/project", undefined, emit);

  // Emit a non-terminal agent_end with assistant text
  port.emit("event", {
    type: "agent_end",
    isTerminal: false,
    messages: [
      { role: "user", content: [{ type: "text", text: "Hello" }] },
      { role: "assistant", content: [{ type: "text", text: "Intermediate chunk" }] },
    ],
  });
  // Verify response was NOT emitted (which would trick responseForwarder into thinking turn is complete)
  const responseEvents = emitted.filter((e) => e.event === "response");
  expect(responseEvents).toEqual([]);

  // Verify intermediateOutput was emitted
  const intermediateEvents = emitted.filter((e) => e.event === "intermediateOutput");
  expect(intermediateEvents.length).toBe(1);
  expect(intermediateEvents[0]?.payload).toMatchObject({
    sessionId: "session-1",
    text: "Intermediate chunk",
    kind: "intermediate",
  });
});
