import { RpcOmpAdapter } from "../../src/omp/rpcAdapter.js";
import { latestAssistantText } from "../../src/omp/assistantText.js";

const sessionFile = process.argv[2];
if (!sessionFile) throw new Error("session file required");
const adapter = new RpcOmpAdapter("omp");
try {
  await adapter.resume({ cwd: process.cwd(), resumeFile: sessionFile, thinking: "medium", maxTimeMs: 60_000 });
  await adapter.prompt(["Ответь одним словом: готово"]);
  const text = latestAssistantText(await adapter.getMessagesPage());
  if (!text) throw new Error("assistant text missing");
  console.log(JSON.stringify({ ok: true, text }));
} finally {
  await adapter.close();
}
