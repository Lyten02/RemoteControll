import type { RpcClient } from "./rpcClient.js";

function eventType(value: unknown): string | undefined {
  return value && typeof value === "object" && "type" in value && typeof value.type === "string" ? value.type : undefined;
}
export function waitForPromptCompletion(client: RpcClient, timeoutMs: number): { promise: Promise<void>; cancel(): void } {
  let timer: NodeJS.Timeout;
  let listener: (event: unknown) => void = () => undefined;
  let transportListener: (error: Error) => void = () => undefined;
  const cleanup = (): void => {
    clearTimeout(timer);
    client.off("event", listener);
    client.off("transportError", transportListener);
  };
  const promise = new Promise<void>((resolve, reject) => {
    const finish = (error?: Error) => {
      cleanup();
      if (error) reject(error); else resolve();
    };
    const arm = () => { clearTimeout(timer); timer = setTimeout(() => finish(new Error("OMP agent stopped producing events")), timeoutMs); };
    listener = (event) => {
      const type = eventType(event); const terminal = !event || typeof event !== "object" ||
        !("isTerminal" in event) || event.isTerminal !== false;
      if ((type === "agent_end" && terminal) || type === "prompt_result") finish(); else arm();
    };
    transportListener = (error) => finish(error);
    client.on("event", listener);
    client.on("transportError", transportListener);
    arm();
  });
  return { promise, cancel: cleanup };
}
