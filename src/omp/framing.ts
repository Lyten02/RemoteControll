import { EventEmitter } from "node:events";
import type { Readable } from "node:stream";
import { rpcFrame } from "./rpcTypes.js";

export class JsonLineReader extends EventEmitter {
  private buffer = "";
  constructor(stream: Readable, private readonly maxBytes = 1_048_576) {
    super();
    stream.setEncoding("utf8");
    stream.on("data", (chunk: string) => this.accept(chunk));
    stream.on("end", () => this.emit("end"));
    stream.on("error", (error) => this.emit("error", error));
  }
  private accept(chunk: string): void {
    this.buffer += chunk;
    if (Buffer.byteLength(this.buffer) > this.maxBytes) return this.fail(new Error("RPC frame exceeds limit"));
    let newline = this.buffer.indexOf("\n");
    while (newline >= 0) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (line) {
        try { this.emit("frame", rpcFrame.parse(JSON.parse(line))); }
        catch (error) { return this.fail(new Error("Malformed RPC frame", { cause: error })); }
      }
      newline = this.buffer.indexOf("\n");
    }
  }
  private fail(error: Error): void {
    this.buffer = "";
    this.emit("error", error);
  }
}
