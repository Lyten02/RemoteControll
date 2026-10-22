import { rpcChunkFrame, rpcFrame, type RpcChunkFrame, type RpcFrame } from "./rpcTypes.js";

const MAX_CHUNK_PAYLOAD_BYTES = 256 * 1_024;

interface PendingChunks {
  chunkId: string;
  count: number;
  byteLength: number;
  nextIndex: number;
  receivedBytes: number;
  chunks: Buffer[];
}

function validMetadata(frame: RpcChunkFrame, maxFrameBytes: number, maxReassembledFrameBytes: number): boolean {
  const maxChunkCount = Math.ceil(maxReassembledFrameBytes / MAX_CHUNK_PAYLOAD_BYTES);
  return [frame.chunkId.length > 0, frame.chunkId.length <= 128, frame.index >= 0, frame.count >= 2,
    frame.count <= maxChunkCount, frame.index < frame.count, frame.byteLength >= maxFrameBytes,
    frame.byteLength <= maxReassembledFrameBytes, frame.data.length > 0].every(Boolean);
}

function matchesPending(frame: RpcChunkFrame, pending: PendingChunks): boolean {
  return [pending.chunkId === frame.chunkId, pending.count === frame.count,
    pending.byteLength === frame.byteLength, pending.nextIndex === frame.index].every(Boolean);
}

export class RpcFrameDecoder {
  private pending: PendingChunks | undefined;

  constructor(private maxFrameBytes: number, private maxReassembledFrameBytes: number) {}

  push(value: unknown): RpcFrame | undefined {
    const parsedChunk = rpcChunkFrame.safeParse(value);
    if (!parsedChunk.success) {
      if (this.pending) throw new Error("RPC chunk sequence was interrupted");
      return rpcFrame.parse(value);
    }
    return this.acceptChunk(parsedChunk.data);
  }

  reset(): void { this.pending = undefined; }

  configureLimits(maxFrameBytes: number, maxReassembledFrameBytes: number): void {
    if (this.pending) throw new Error("Cannot change RPC limits during chunk reassembly");
    if (!Number.isSafeInteger(maxFrameBytes) || maxFrameBytes <= 0 ||
      !Number.isSafeInteger(maxReassembledFrameBytes) || maxReassembledFrameBytes < maxFrameBytes) {
      throw new Error("Invalid RPC transport limits");
    }
    this.maxFrameBytes = maxFrameBytes;
    this.maxReassembledFrameBytes = maxReassembledFrameBytes;
  }

  getLimits(): { maxFrameBytes: number; maxReassembledFrameBytes: number } {
    return { maxFrameBytes: this.maxFrameBytes, maxReassembledFrameBytes: this.maxReassembledFrameBytes };
  }

  private acceptChunk(frame: RpcChunkFrame): RpcFrame | undefined {
    if (!validMetadata(frame, this.maxFrameBytes, this.maxReassembledFrameBytes))
      throw new Error("Invalid RPC chunk metadata");
    const chunk = Buffer.from(frame.data, "base64");
    if (chunk.toString("base64") !== frame.data) throw new Error("Invalid RPC chunk data");
    if (chunk.length > MAX_CHUNK_PAYLOAD_BYTES) throw new Error("RPC chunk payload exceeds the transport limit");

    if (!this.pending) {
      if (frame.index !== 0) throw new Error("RPC chunk sequence must start at index 0");
      this.pending = { chunkId: frame.chunkId, count: frame.count, byteLength: frame.byteLength,
        nextIndex: 0, receivedBytes: 0, chunks: [] };
    }
    const pending = this.pending;
    if (!matchesPending(frame, pending)) throw new Error("RPC chunk sequence mismatch");
    pending.chunks.push(chunk);
    pending.receivedBytes += chunk.length;
    pending.nextIndex += 1;
    if (pending.receivedBytes > pending.byteLength) throw new Error("RPC chunk sequence exceeds its declared length");
    if (pending.nextIndex < pending.count) return undefined;
    if (pending.receivedBytes !== pending.byteLength) throw new Error("RPC chunk sequence length mismatch");

    this.pending = undefined;
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(pending.chunks));
      return rpcFrame.parse(JSON.parse(text));
    } catch (error) {
      throw new Error("Failed to decode reassembled RPC frame", { cause: error });
    }
  }
}
