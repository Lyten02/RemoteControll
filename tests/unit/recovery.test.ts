import { reconcileSessions, type RecoveryProcessControl } from "../../src/application/recovery.js";
import type { TopicSessionRecord } from "../../src/persistence/sessions.js";

const base: TopicSessionRecord = {
  id: "session", chatId: "chat", threadId: 1, projectId: "project", sessionId: "agent-session",
  sessionFile: "session.jsonl", title: "Topic", state: "running", model: null,
  thinking: "medium", maxTime: 1_000, childPid: 42, processStartedAt: "start-token",
  processSessionIdentity: "agent-session", processExecutable: process.execPath,
  daemonInstanceId: "old-daemon", lastActivity: 1, lastError: null,
};

function setup(record: TopicSessionRecord, actual = { pid: 42, startedAt: "start-token", executable: process.execPath }) {
  const states: unknown[][] = []; const terminate = jest.fn(() => Promise.resolve());
  const inspect = jest.fn(() => Promise.resolve(actual));
  const repository = { running: () => [record], updateState: (...args: unknown[]) => states.push(args) };
  const processes: RecoveryProcessControl = { inspect, terminate };
  return { repository, processes, inspect, terminate, states };
}

it("terminates an exactly identified orphan tree and finalizes ownership", async () => {
  const test = setup(base);
  await reconcileSessions(test.repository as never, "new-daemon", test.processes, 25);
  expect(test.terminate).toHaveBeenCalledWith(
    { pid: 42, startedAt: "start-token", executable: process.execPath }, 25);
  expect(test.states).toEqual([["session", "resumable", null, "Stopped orphan from previous daemon instance"]]);
});

it("does not signal a reused or mismatched PID", async () => {
  const test = setup(base, { pid: 42, startedAt: "different-start", executable: process.execPath });
  await reconcileSessions(test.repository as never, "new-daemon", test.processes);
  expect(test.terminate).not.toHaveBeenCalled();
  expect(test.states.at(-1)).toEqual(["session", "resumable", null,
    "Process ownership mismatch after daemon restart"]);
});

it("does not inspect or signal incomplete ownership", async () => {
  const test = setup({ ...base, daemonInstanceId: null });
  await reconcileSessions(test.repository as never, "new-daemon", test.processes);
  expect(test.inspect).not.toHaveBeenCalled(); expect(test.terminate).not.toHaveBeenCalled();
  expect(test.states.at(-1)).toEqual(["session", "resumable", null,
    "Incomplete process ownership after daemon restart"]);
});

it("does not signal ownership assigned to a different session", async () => {
  const test = setup({ ...base, processSessionIdentity: "other-session" });
  await reconcileSessions(test.repository as never, "new-daemon", test.processes);
  expect(test.inspect).not.toHaveBeenCalled(); expect(test.terminate).not.toHaveBeenCalled();
  expect(test.states.at(-1)).toEqual(["session", "resumable", null,
    "Persisted process owner does not match its session"]);
});

it("retains process identity and rejects when orphan termination fails", async () => {
  const test = setup(base);
  test.terminate.mockReturnValueOnce(Promise.reject(new Error("access denied")));
  await expect(reconcileSessions(test.repository as never, "new-daemon", test.processes, 25))
    .rejects.toThrow("Failed to stop owned orphan processes during recovery");
  expect(test.states.at(-1)).toEqual(["session", "failed", 42, "Failed to stop owned orphan: access denied"]);
});
