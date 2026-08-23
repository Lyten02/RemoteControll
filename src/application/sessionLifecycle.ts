export type SessionLifecycleState = "inactive" | "starting" | "idle" | "running" | "stopping" | "archived";

export interface SessionLifecycleSlot<T> {
  state: SessionLifecycleState;
  cancelled: boolean;
  startup?: Promise<T>;
  stop?: Promise<void>;
}

export function lifecycleError(value: unknown): Error {
  if (value instanceof Error) return value;
  return new Error(typeof value === "string" ? value : "Session lifecycle operation failed");
}

export class SessionLifecycles<T> {
  private readonly slots = new Map<string, SessionLifecycleSlot<T>>();

  get(sessionId: string): SessionLifecycleSlot<T> | undefined { return this.slots.get(sessionId); }

  begin(sessionId: string): SessionLifecycleSlot<T> {
    const current = this.slots.get(sessionId);
    if (current?.state === "starting") return current;
    if (current?.state === "stopping" || current?.state === "archived")
      throw new Error(`Session ${sessionId} is ${current.state}`);
    const slot = current ?? { state: "inactive", cancelled: false };
    slot.state = "starting"; slot.cancelled = false; this.slots.set(sessionId, slot);
    return slot;
  }

  attachStartup(slot: SessionLifecycleSlot<T>, startup: Promise<T>): void { slot.startup = startup; }
  countLive(): number {
    let count = 0;
    for (const slot of this.slots.values()) if (slot.state !== "inactive" && slot.state !== "archived") count += 1;
    return count;
  }
  markIdle(slot: SessionLifecycleSlot<T>): void {
    if (!slot.cancelled) slot.state = "idle";
  }
  markStarting(slot: SessionLifecycleSlot<T>): void {
    if (!slot.cancelled) slot.state = "starting";
  }
  markRunning(sessionId: string): void {
    const slot = this.slots.get(sessionId); if (slot && !slot.cancelled) slot.state = "running";
  }
  markInactive(slot: SessionLifecycleSlot<T>): void {
    if (!slot.cancelled) slot.state = "inactive";
  }
  cancel(sessionId: string): SessionLifecycleSlot<T> {
    const slot = this.slots.get(sessionId) ?? { state: "inactive", cancelled: false };
    if (slot.state !== "archived") { slot.cancelled = true; slot.state = "stopping"; }
    this.slots.set(sessionId, slot); return slot;
  }
  attachStop(slot: SessionLifecycleSlot<T>, stop: Promise<void>): void { slot.stop = stop; }
  finishStop(slot: SessionLifecycleSlot<T>): void { slot.state = "archived"; delete slot.startup; }
  clearStop(slot: SessionLifecycleSlot<T>): void { delete slot.stop; }
  isStopping(sessionId: string): boolean {
    const slot = this.slots.get(sessionId); return slot?.state === "stopping" || slot?.state === "archived";
  }
}
