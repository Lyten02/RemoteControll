import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { ProjectService } from "../../src/application/projectService.js";
import { migrate } from "../../src/persistence/migrations.js";
import { ProjectRepository } from "../../src/persistence/projects.js";

describe("ProjectService", () => {
  let rootDir: string;
  let db: Database.Database;
  let repository: ProjectRepository;
  let service: ProjectService;

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), "project-service-"));
    db = new Database(":memory:");
    migrate(db);
    repository = new ProjectRepository(db);
    service = new ProjectService(repository, [rootDir]);
  });

  afterEach(async () => {
    db.close();
    await rm(rootDir, { recursive: true, force: true });
  });

  it("rejects regular files and leaves no project row", async () => {
    const filePath = join(rootDir, "not-a-directory.txt");
    await writeFile(filePath, "content", "utf8");

    await expect(service.register(filePath, true)).rejects.toThrow("Путь проекта должен быть каталогом.");
    expect(repository.list(10, 0)).toEqual([]);
    expect(repository.findByCanonicalPath(filePath)).toBeUndefined();
  });

  it("registers an existing directory and idempotently returns the same project", async () => {
    const projectDir = join(rootDir, "my-app");
    await mkdir(projectDir);

    const first = await service.register(projectDir, true);
    expect(first.alreadyRegistered).toBe(false);
    expect(first.project.canonicalPath).toContain("my-app");
    expect(repository.list(10, 0)).toHaveLength(1);

    const second = await service.register(projectDir, true);
    expect(second.alreadyRegistered).toBe(true);
    expect(second.project.id).toBe(first.project.id);
    expect(repository.list(10, 0)).toHaveLength(1);
  });
});
