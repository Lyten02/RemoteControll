import { RpcOmpAdapter } from "../../src/omp/rpcAdapter.js";

const adapter = new RpcOmpAdapter("omp"); let received: unknown;
adapter.on("event", (event) => {
  if (event && typeof event === "object" && "type" in event && event.type === "host_tool_call") console.error(`CALL ${JSON.stringify(event)}`);
});
adapter.setHostToolHandler(async (input) => { received = input; console.error(`HANDLER ${JSON.stringify(input)}`); return "attachment accepted"; });
try {
  await adapter.start({ cwd: process.cwd(), thinking: "medium", maxTimeMs: 120_000 });
  await adapter.prompt(["Прикрепи к ответу локальный файл package.json как документ для пользователя."]);
  if (!received) throw new Error("attachment host tool was not called");
  console.log(JSON.stringify({ ok: true, received }));
} finally { await adapter.close(); }
