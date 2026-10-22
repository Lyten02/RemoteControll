interface ResponseEvent {
  sessionId?: string; turnId?: string; error?: unknown; droppedQueueIds?: string[];
  reason?: string;
}
interface Events { on?(event: string, listener: (event: ResponseEvent) => void): unknown;
  off?(event: string, listener: (event: ResponseEvent) => void): unknown }
const failure = (value: unknown, fallback: string): Error => value instanceof Error ? value : new Error(fallback);

export async function submitScheduled(events: Events, sessionId: string, turnId: string,
  submit: () => Promise<"sent" | "queued">): Promise<"sent" | "queued"> {
  if (!events.on || !events.off) return submit();
  let outcome: Error | null | undefined; let settle!: (result: Error | null) => void;
  const terminal = new Promise<Error | null>((resolve) => { settle = resolve; });
  const finish = (result: Error | null): void => { if (outcome !== undefined) return; outcome = result; settle(result); };
  const response = (event: ResponseEvent): void => {
    if (event.sessionId !== sessionId || event.turnId !== turnId) return;
    finish(event.error === undefined ? null : failure(event.error, "Scheduled turn failed"));
  };
  const responseError = (event: ResponseEvent): void => {
    if (event.sessionId === sessionId && (event.turnId === turnId || event.droppedQueueIds?.includes(turnId)))
      finish(failure(event.error, "Scheduled turn transport failed"));
  };
  const closed = (event: ResponseEvent): void => {
    if (event.sessionId === sessionId && (event.turnId === turnId || event.droppedQueueIds?.includes(turnId)))
      finish(new Error(`Scheduled target session closed: ${event.reason ?? "unknown"}`));
  };
  events.on("response", response); events.on("responseError", responseError); events.on("sessionClosed", closed);
  try {
    const result = await submit(); const final = result === "queued" ? await terminal : outcome;
    if (final instanceof Error) throw final;
    return result;
  } finally {
    events.off("response", response); events.off("responseError", responseError); events.off("sessionClosed", closed);
  }
}
