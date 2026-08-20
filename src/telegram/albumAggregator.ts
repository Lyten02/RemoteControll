import type { InboundEnvelope } from "./inboundEnvelope.js";

interface Album { items: InboundEnvelope[]; timer: NodeJS.Timeout }

export class AlbumAggregator {
  private readonly albums = new Map<string, Album>();
  constructor(private readonly windowMs: number, private readonly dispatch: (items: InboundEnvelope[]) => void) {}

  accept(envelope: InboundEnvelope): "single" | "queued" | "overflow" {
    if (!envelope.mediaGroupId) { this.dispatch([envelope]); return "single"; }
    const key = `${envelope.chatId}:${envelope.mediaGroupId}`;
    const current = this.albums.get(key);
    if (current && current.items.length >= 10) return "overflow";
    if (current) { current.items.push(envelope); return "queued"; }
    const timer = setTimeout(() => this.flush(key), this.windowMs);
    this.albums.set(key, { items: [envelope], timer });
    return "queued";
  }

  flush(key: string): void {
    const album = this.albums.get(key);
    if (!album) return;
    clearTimeout(album.timer);
    this.albums.delete(key);
    album.items.sort((a, b) => a.messageId - b.messageId);
    this.dispatch(album.items);
  }

  close(): void {
    for (const key of this.albums.keys()) this.flush(key);
  }
}
