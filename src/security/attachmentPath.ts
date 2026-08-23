import { createHash } from "node:crypto";
import { mkdir, open, realpath, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { resolveAllowedExistingPath } from "./pathPolicy.js";

export function sanitizeFilename(name: string): string {
  const clean = basename(name).replace(/[<>:"/\\|?*]/g, "_").replaceAll(String.fromCharCode(0), "_").trim();
  return clean.slice(0, 180) || "attachment";
}
function safeSessionDirectory(sessionId: string): string {
  const prefix = sessionId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 48) || "session";
  const digest = createHash("sha256").update(sessionId).digest("hex").slice(0, 16);
  return `${prefix}-${digest}`;
}

export async function attachmentDirectory(
  project: string,
  sessionId: string,
  messageId: bigint,
  roots: readonly string[],
): Promise<string> {
  const canonicalProject = await resolveAllowedExistingPath(project, roots);
  const directory = join(canonicalProject, ".omp-telegram", "inbox", safeSessionDirectory(sessionId), String(messageId));
  await mkdir(directory, { recursive: true });
  return realpath(directory);
}

export async function excludeAttachmentDirectory(project: string, confirmed: boolean): Promise<void> {
  if (!confirmed) return;
  try {
    const file = join(project, ".git", "info", "exclude");
    const handle = await open(file, "a+");
    const text = await handle.readFile("utf8");
    if (!text.includes(".omp-telegram/")) await handle.appendFile("\n.omp-telegram/\n");
    await handle.close();
  } catch {
    const file = join(project, ".gitignore");
    const handle = await open(file, "a+").catch(async () => {
      await writeFile(file, "", "utf8");
      return open(file, "a+");
    });
    const text = await handle.readFile("utf8");
    if (!text.includes(".omp-telegram/")) await handle.appendFile("\n.omp-telegram/\n");
    await handle.close();
  }
}
