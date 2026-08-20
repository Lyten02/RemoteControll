import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { resolveAllowedExistingPath } from "../security/pathPolicy.js";

export type MediaMethod = "sendPhoto" | "sendAudio" | "sendVideo" | "sendVoice" | "sendAnimation" | "sendSticker" | "sendDocument";

export function methodForMime(mime: string | undefined): MediaMethod {
  if (mime === "image/jpeg" || mime === "image/png" || mime === "image/webp") return "sendPhoto";
  if (mime?.startsWith("audio/") && mime !== "audio/ogg") return "sendAudio";
  if (mime === "video/mp4") return "sendVideo";
  if (mime === "audio/ogg") return "sendVoice";
  if (mime === "image/gif") return "sendAnimation";
  if (mime === "application/x-tgsticker") return "sendSticker";
  return "sendDocument";
}

export async function validateOutbound(path: string, roots: readonly string[], mime?: string): Promise<{ path: string; size: number; sha256: string; method: MediaMethod }> {
  const canonical = await resolveAllowedExistingPath(path, roots);
  const info = await stat(canonical);
  const method = methodForMime(mime);
  const limit = method === "sendPhoto" ? 10 * 1024 * 1024 : 50 * 1024 * 1024;
  if (!info.isFile() || info.size > limit) throw new Error(`Outbound file exceeds ${limit} bytes`);
  const hash = createHash("sha256");
  await new Promise<void>((resolve, reject) => createReadStream(canonical).on("data", (chunk) => hash.update(chunk)).on("end", resolve).on("error", reject));
  return { path: canonical, size: info.size, sha256: hash.digest("hex"), method };
}
