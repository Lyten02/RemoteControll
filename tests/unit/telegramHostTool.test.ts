import { PassThrough } from "node:stream";
import { hostToolCall, telegramHostTool } from "../../src/omp/telegramHostTool.js";
import { RpcClient } from "../../src/omp/rpcClient.js";

it("defines a typed essential telegram media tool", () => {
  expect(telegramHostTool.name).toBe("telegram_send_attachment"); expect(telegramHostTool.loadMode).toBe("essential");
  expect(telegramHostTool.parameters.required).toEqual(["operation", "path"]);
});
it("accepts only telegram host tool calls", () => {
  expect(hostToolCall({ type: "host_tool_call", id: "h1", toolName: "telegram_send_attachment", arguments: { path: "a" } }))
    .toMatchObject({ id: "h1", toolName: "telegram_send_attachment" });
  expect(hostToolCall({ type: "host_tool_call", id: "h2", toolName: "other" })).toBeUndefined();
});
it("writes uncorrelated host tool results", () => {
  const stream = new PassThrough(); const client = new RpcClient(stream); client.send({ type: "host_tool_result", id: "h1" });
  const chunk: unknown = stream.read(); const text = Buffer.isBuffer(chunk) ? chunk.toString("utf8") : "{}";
  expect(JSON.parse(text) as unknown).toEqual({ type: "host_tool_result", id: "h1" });
});
