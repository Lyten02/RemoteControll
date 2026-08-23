import type { Api } from "grammy";
import type { InboundEnvelope } from "./inboundEnvelope.js";
import { TelegramFileGateway } from "./fileGateway.js";

export class InboundFileLoader {
  constructor(private readonly api: Api, private readonly gateway: TelegramFileGateway,
    private readonly workspaceRoots: string[]) {}
  async load(envelope: InboundEnvelope, cwd: string, sessionId: string): Promise<InboundEnvelope> {
    if (!envelope.attachments.length) return envelope;
    const attachments = await Promise.all(envelope.attachments.map(async (attachment) => {
      const file = await this.api.getFile(attachment.fileId);
      if (!file.file_path) throw new Error("Telegram did not provide an attachment path");
      const stored = await this.gateway.download({ fileId: attachment.fileId, filePath: file.file_path,
        ...(attachment.size === undefined ? {} : { size: attachment.size }),
        ...(attachment.filename ? { filename: attachment.filename } : {}),
        ...(attachment.mime ? { mime: attachment.mime } : {}) }, cwd, sessionId, BigInt(envelope.messageId), this.workspaceRoots);
      return { ...attachment, localPath: stored.path, filename: stored.name,
        ...(stored.mime ? { mime: stored.mime } : {}), size: stored.size };
    }));
    return { ...envelope, attachments };
  }
}
