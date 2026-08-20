import type { RpcClient } from "./rpcClient.js";

function eventType(value: unknown): string | undefined {
  return value && typeof value === "object" && "type" in value && typeof value.type === "string" ? value.type : undefined;
}
export function waitForPromptCompletion(client: RpcClient, timeoutMs: number): { promise: Promise<void>; cancel(): void } {
  let timer: NodeJS.Timeout; let listener: (event: unknown) => void = () => undefined;
  const promise = new Promise<void>((resolve, reject) => {
    const finish = (error?: Error) => {
      clearTimeout(timer); client.off("event", listener);
      if (error) reject(error); else resolve();
    };
    const arm = () => { clearTimeout(timer); timer = setTimeout(() => finish(new Error("OMP agent stopped producing events")), timeoutMs); };
    listener = (event) => {
      const type = eventType(event); const terminal = !event || typeof event !== "object" ||
        !("isTerminal" in event) || event.isTerminal !== false;
      if ((type === "agent_end" && terminal) || type === "prompt_result") finish(); else arm();
    };
    client.on("event", listener); arm();
  });
  return { promise, cancel: () => { clearTimeout(timer); client.off("event", listener); } };
}
