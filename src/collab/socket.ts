import { open, pack, seal, unpack } from "./protocol.js";

export interface CollabSocketCallbacks {
  onFrame(frame: unknown, peerId: number): void;
  onControl(message: unknown): void;
  onClose(reason: string): void;
}

export class CollabSocket {
  private socket: WebSocket | undefined;
  private sendChain = Promise.resolve();
  constructor(private readonly url: string, private readonly key: CryptoKey,
    private readonly callbacks: CollabSocketCallbacks) {}

  async connect(timeoutMs = 15_000): Promise<void> {
    const socket = new WebSocket(`${this.url}?role=host`); socket.binaryType = "arraybuffer"; this.socket = socket;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { socket.close(); reject(new Error("OMP Collab relay connection timed out")); }, timeoutMs);
      socket.onopen = () => { clearTimeout(timer); resolve(); };
      socket.onerror = () => { clearTimeout(timer); reject(new Error("OMP Collab relay connection failed")); };
      socket.onclose = (event) => {
        clearTimeout(timer); if (this.socket === socket) this.socket = undefined;
        this.callbacks.onClose(event.reason || `relay closed (${event.code})`);
      };
      socket.onmessage = (event) => void this.receive(event.data);
    });
  }

  send(frame: unknown, peerId = 0): void {
    this.sendChain = this.sendChain.then(async () => {
      const socket = this.socket; if (!socket || socket.readyState !== WebSocket.OPEN) return;
      socket.send(pack(peerId, await seal(this.key, frame)));
    }).catch(() => undefined);
  }

  close(): void {
    const socket = this.socket; this.socket = undefined;
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close(1000);
  }

  private async receive(value: unknown): Promise<void> {
    if (typeof value === "string") {
      try { this.callbacks.onControl(JSON.parse(value)); } catch { /* Ignore malformed relay control frames. */ }
      return;
    }
    let bytes: Uint8Array;
    if (value instanceof ArrayBuffer) bytes = new Uint8Array(value);
    else if (value instanceof Blob) bytes = new Uint8Array(await value.arrayBuffer());
    else if (ArrayBuffer.isView(value)) bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    else return;
    const envelope = unpack(bytes); if (!envelope) return;
    try { this.callbacks.onFrame(await open(this.key, envelope.payload), envelope.peerId); }
    catch { this.callbacks.onClose("bad collab key or corrupted relay frame"); this.close(); }
  }
}
