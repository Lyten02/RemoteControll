import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { rename, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { attachmentDirectory, sanitizeFilename } from "../security/attachmentPath.js";

export interface TelegramFileMeta { fileId: string; filePath: string; size?: number; filename?: string; mime?: string }
export interface StoredFile { path: string; name: string; mime?: string; sha256: string; size: number; fileId: string }

function sniff(header: Buffer): string | undefined {
  if (header.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) return "image/png";
  if (header.subarray(0, 3).toString() === "GIF") return "image/gif";
  if (header[0] === 0xff && header[1] === 0xd8) return "image/jpeg";
  if (header.subarray(0, 4).toString() === "RIFF" && header.subarray(8, 12).toString() === "WEBP") return "image/webp";
  return undefined;
}

export class TelegramFileGateway {
  constructor(private readonly token: string, private readonly maxBytes: number, private readonly apiRoot = "https://api.telegram.org") {}
  async download(meta: TelegramFileMeta, project: string, sessionId: string, messageId: bigint, roots: string[]): Promise<StoredFile> {
    if (meta.size !== undefined && meta.size > this.maxBytes) throw new Error("Telegram file exceeds inbound limit");
    const directory = await attachmentDirectory(project, sessionId, messageId, roots);
    const name = sanitizeFilename(meta.filename ?? basename(meta.filePath) ?? "attachment");
    const target = join(directory, name); const partial = `${target}.partial`;
    const response = await fetch(`${this.apiRoot}/file/bot${this.token}/${meta.filePath}`);
    if (!response.ok || !response.body) throw new Error(`Telegram download failed: ${response.status}`);
    const hash = createHash("sha256"); let size = 0; const prefix: Buffer[] = []; const maxBytes = this.maxBytes;
    const guard = new Transform({ transform(chunk: Buffer, _encoding, callback) {
      size += chunk.length;
      if (size > maxBytes) return callback(new Error("Telegram stream exceeds inbound limit"));
      if (Buffer.concat(prefix).length < 16) prefix.push(chunk.subarray(0, 16));
      hash.update(chunk); callback(null, chunk);
    } });
    try { await pipeline(Readable.fromWeb(response.body as never), guard, createWriteStream(partial, { flags: "wx" })); await rename(partial, target); }
    catch (error) { await rm(partial, { force: true }); throw error; }
    const detected = sniff(Buffer.concat(prefix));
    if (meta.mime?.startsWith("image/") && detected && detected !== meta.mime) { await rm(target); throw new Error("Attachment MIME mismatch"); }
    return { path: target, name, ...(detected ?? meta.mime ? { mime: detected ?? meta.mime } : {}), sha256: hash.digest("hex"), size, fileId: meta.fileId };
  }
}
