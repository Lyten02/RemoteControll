import { createHash } from "node:crypto";
import { lstat, mkdir, open, readFile, realpath } from "node:fs/promises";
import { basename, isAbsolute, join, resolve } from "node:path";
import { resolveAllowedDestination, resolveAllowedExistingPath } from "./pathPolicy.js";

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
  const safeDestination = await resolveAllowedDestination(directory, roots);
  await mkdir(safeDestination, { recursive: true });
  return resolveAllowedExistingPath(safeDestination, roots);
}

async function appendExcludeIfAllowed(file: string, roots: readonly string[]): Promise<boolean> {
  const safeFile = roots.length > 0 ? await resolveAllowedDestination(file, roots) : file;
  const handle = await open(safeFile, "a+");
  try {
    const text = await handle.readFile("utf8");
    if (!text.includes(".omp-telegram/")) await handle.appendFile("\n.omp-telegram/\n");
    return true;
  } finally {
    await handle.close();
  }
}

async function resolveGitMetadataDir(project: string, roots: readonly string[]): Promise<string | undefined> {
  const gitPath = join(project, ".git");
  try {
    const st = await lstat(gitPath);
    if (st.isDirectory()) return roots.length > 0 ? resolveAllowedExistingPath(gitPath, roots) : realpath(gitPath);
    if (st.isFile()) {
      const content = await readFile(gitPath, "utf8");
      const match = content.match(/^gitdir:\s*([^\r\n]+)/);
      if (match?.[1]) {
        const rawDir = match[1].trim();
        const target = isAbsolute(rawDir) ? rawDir : resolve(project, rawDir);
        return roots.length > 0 ? resolveAllowedExistingPath(target, roots) : realpath(target);
      }
    }
  } catch { /* Git metadata dir not available or outside roots */ }
  return undefined;
}

export async function excludeAttachmentDirectory(
  project: string,
  confirmed: boolean,
  roots: readonly string[] = [],
): Promise<void> {
  if (!confirmed) return;
  const canonicalProject = roots.length > 0 ? await resolveAllowedExistingPath(project, roots) : await realpath(project);
  const gitDir = await resolveGitMetadataDir(canonicalProject, roots);
  if (gitDir) {
    try {
      const excludeFile = join(gitDir, "info", "exclude");
      const done = await appendExcludeIfAllowed(excludeFile, roots);
      if (done) return;
    } catch { /* Try .gitignore fallback if info/exclude escapes or fails */ }
  }
  try {
    const gitignore = join(canonicalProject, ".gitignore");
    await appendExcludeIfAllowed(gitignore, roots);
  } catch { /* Ignore if project root does not permit .gitignore */ }
}
