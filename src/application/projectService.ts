import { execFile } from "node:child_process";
import { mkdir, stat } from "node:fs/promises";
import { basename } from "node:path";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import type { ProjectRepository, ProjectRecord } from "../persistence/projects.js";
import { excludeAttachmentDirectory } from "../security/attachmentPath.js";
import { resolveAllowedDestination, resolveAllowedExistingPath } from "../security/pathPolicy.js";

const run = promisify(execFile);

export class ProjectService {
  constructor(private readonly projects: ProjectRepository, private readonly roots: string[]) {}
  async register(path: string, confirmed: boolean): Promise<{ project: ProjectRecord; alreadyRegistered: boolean }> {
    if (!confirmed) throw new Error("Project registration requires owner confirmation");
    const canonical = await resolveAllowedExistingPath(path, this.roots);
    const fileStat = await stat(canonical);
    if (!fileStat.isDirectory()) throw new Error("Путь проекта должен быть каталогом.");
    const existing = this.projects.findByCanonicalPath(canonical);
    if (existing) return { project: existing, alreadyRegistered: true };
    return { project: await this.store(canonical, "existing", confirmed), alreadyRegistered: false };
  }
  async create(path: string, confirmed: boolean): Promise<ProjectRecord> {
    if (!confirmed) throw new Error("Project creation requires owner confirmation");
    const destination = await resolveAllowedDestination(path, this.roots);
    await mkdir(destination); return this.store(await resolveAllowedExistingPath(destination, this.roots), "created", confirmed);
  }
  async clone(url: string, destination: string, confirmed: boolean): Promise<ProjectRecord> {
    if (!confirmed) throw new Error("Clone requires owner confirmation");
    if (!/^(https?:\/\/|ssh:\/\/|git@)/.test(url)) throw new Error("Unsupported Git URL");
    const canonicalDestination = await resolveAllowedDestination(destination, this.roots);
    await run("git", ["clone", "--", url, canonicalDestination], { windowsHide: true });
    return this.store(await resolveAllowedExistingPath(canonicalDestination, this.roots), "cloned", confirmed);
  }
  private async store(path: string, origin: ProjectRecord["origin"], confirmed: boolean): Promise<ProjectRecord> {
    const fileStat = await stat(path);
    if (!fileStat.isDirectory()) throw new Error("Путь проекта должен быть каталогом.");
    await excludeAttachmentDirectory(path, confirmed, this.roots);
    const now = Date.now(); const record = { id: randomUUID(), displayName: basename(path), canonicalPath: path,
      origin, createdAt: now, updatedAt: now, archivedAt: null } satisfies ProjectRecord;
    try {
      this.projects.create(record);
      return record;
    } catch (error) {
      const existing = this.projects.findByCanonicalPath(path);
      if (existing) return existing;
      throw error;
    }
  }
}
