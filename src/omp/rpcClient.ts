import { EventEmitter } from "node:events";
import type { Writable } from "node:stream";
import type { RpcFrame } from "./rpcTypes.js";

interface Pending { resolve(value: unknown): void; reject(error: Error): void }

export class RpcClient extends EventEmitter {
  private readonly pending = new Map<string, Pending>();
  private sequence = 0;
  private transportFailure: Error | undefined;
  constructor(private readonly input: Writable, private readonly timeoutMs = 15_000) { super(); }

  command(command: string, args: Record<string, unknown> = {}): Promise<unknown> {
    if (this.transportFailure) return Promise.reject(this.transportFailure);
    const id = String(++this.sequence);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id); reject(new Error(`OMP RPC command timed out: ${command}`));
      }, this.timeoutMs);
      this.pending.set(id, { resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (error) => { clearTimeout(timer); reject(error); } });
      this.input.write(`${JSON.stringify({ id, type: command, ...args })}\n`, (error) => {
        if (error) { const pending = this.pending.get(id); this.pending.delete(id); pending?.reject(error); }
      });
    });
  }
  send(frame: Record<string, unknown>): void {
    if (this.transportFailure) return;
    this.input.write(`${JSON.stringify(frame)}\n`, (error) => {
      if (!error) return;
      this.fail(error);
    });
  }

  accept(frame: RpcFrame): void {
    if (frame.type !== "response" || typeof frame.id !== "string") { this.emit("event", frame); return; }
    const pending = this.pending.get(frame.id);
    if (!pending) { this.emit("lateResponse", frame); return; }
    this.pending.delete(frame.id);
    if (frame.success) pending.resolve(frame.data);
    else pending.reject(new Error(`OMP command failed: ${JSON.stringify(frame.error)}`));
  }

  fail(error: Error): void {
    if (this.transportFailure) return;
    this.transportFailure = error;
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
    this.emit("transportError", error);
  }
}
