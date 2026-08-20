import { CodexAdapter } from "../../src/codex/adapter.js";
const adapter = new CodexAdapter("codex");
try {
  await adapter.start({ cwd: process.cwd(), thinking: "medium", maxTimeMs: 120_000 });
  const result = await adapter.prompt(["Создай файл .data/codex-smoke.txt с текстом ready. В финальном структурированном ответе напиши text=готово и добавь этот файл в attachments."]);
  if (result.text !== "готово" || !result.attachments[0]?.path.endsWith("codex-smoke.txt")) throw new Error(JSON.stringify(result));
  console.log(JSON.stringify({ ok: true, threadId: result.threadId, text: result.text, attachment: result.attachments[0] }));
} finally { await adapter.close(); }
