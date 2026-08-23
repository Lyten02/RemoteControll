import { createInterface } from "node:readline";

console.log(JSON.stringify({ type: "ready", protocolVersion: 1, supportedProtocolVersions: [1, 2], maxFrameBytes: 1048576, maxReassembledFrameBytes: 67108864 }));
const lines = createInterface({ input: process.stdin });
for await (const line of lines) {
  const request = JSON.parse(line);
  let data = null;
  if (request.type === "negotiate_protocol") data = { protocolVersion: 2 };
  if (request.type === "get_state") data = { sessionId: process.env.FAKE_SESSION_ID ?? "session-1", sessionFile: process.env.FAKE_SESSION_FILE ?? "session.jsonl" };
  if (request.type === "prompt") {
    console.log(JSON.stringify({ type: "agent_start" }));
    console.log(JSON.stringify({ type: "text_delta", text: "done" }));
    console.log(JSON.stringify({ type: "agent_end" }));
    data = { accepted: true };
  }
  console.log(JSON.stringify({ type: "response", id: request.id, command: request.type, success: true, data }));
}
