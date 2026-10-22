import type { OmpSessionPort } from "../omp/port.js";
import { latestAssistantText } from "../omp/assistantText.js";
import type { TopicSessionRecord } from "../persistence/sessions.js";

export type HostToolExecutor = (record: TopicSessionRecord, cwd: string, input: unknown) => Promise<string>;
type Emit = (event: string, payload: unknown) => boolean;

export function configureSessionPort(port: OmpSessionPort, record: TopicSessionRecord, cwd: string,
  executeHostTool: HostToolExecutor | undefined, emit: Emit): void {
  if (executeHostTool) port.setHostToolHandler?.((input) => executeHostTool(record, cwd, input));
  port.on("event", (event: unknown) => {
    if (!event || typeof event !== "object" || !("type" in event)) return;
    emit("agentEvent", { sessionId: record.id, event });
    if (event.type !== "agent_end" || !("isTerminal" in event) || event.isTerminal !== false) return;
    const text = latestAssistantText(event); if (text) emit("intermediateOutput", { sessionId: record.id, text, kind: "intermediate" });
  });
}

export function resultText(result: unknown): string | undefined {
  return result && typeof result === "object" && "text" in result && typeof result.text === "string" ? result.text : undefined;
}

export async function sendSessionAttachments(executeHostTool: HostToolExecutor | undefined,
  record: TopicSessionRecord, cwd: string, result: unknown): Promise<void> {
  if (!executeHostTool || !result || typeof result !== "object" || !("attachments" in result) || !Array.isArray(result.attachments)) return;
  for (const attachment of result.attachments)
    await executeHostTool(record, cwd, { operation: "send_media", ...attachment });
}
