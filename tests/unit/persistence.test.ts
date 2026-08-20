import Database from "better-sqlite3";
import { migrate } from "../../src/persistence/migrations.js";
import { CapabilityRepository } from "../../src/persistence/capabilities.js";
import { ProjectRepository } from "../../src/persistence/projects.js";
import { SessionRepository } from "../../src/persistence/sessions.js";

it("migrates deterministically and stores projects", () => {
  const db = new Database(":memory:");
  migrate(db);
  migrate(db);
  const projects = new ProjectRepository(db);
  projects.create({ id: "p", displayName: "Project", canonicalPath: "/project", origin: "existing",
    createdAt: 1, updatedAt: 1, archivedAt: null });
  expect(projects.find("p")?.displayName).toBe("Project");
  expect((db.prepare("SELECT version FROM schema_version").get() as { version: number }).version).toBe(4);
});

it("atomically records a started session identity, process and backend", () => {
  const db = new Database(":memory:"); migrate(db);
  const projects = new ProjectRepository(db);
  projects.create({ id: "p", displayName: "Project", canonicalPath: "/project", origin: "existing",
    createdAt: 1, updatedAt: 1, archivedAt: null });
  const sessions = new SessionRepository(db);
  sessions.create({ id: "s", chatId: "-1", threadId: 2, projectId: "p", sessionId: null,
    sessionFile: null, title: "Topic", state: "starting", backend: null, model: null,
    thinking: "medium", maxTime: 1000, childPid: null, lastActivity: 1, lastError: "old" });
  sessions.markStarted("s", { sessionId: "omp-1", sessionFile: "session.jsonl", childPid: 123 }, "omp");
  expect(sessions.find("s")).toMatchObject({ sessionId: "omp-1", sessionFile: "session.jsonl",
    childPid: 123, backend: "omp", state: "idle", lastError: null });
  sessions.create({ id: "c", chatId: "-1", threadId: 3, projectId: "p", sessionId: null,
    sessionFile: null, title: "Codex", state: "starting", backend: null, model: null,
    thinking: "medium", maxTime: 1000, childPid: null, lastActivity: 1, lastError: null });
  sessions.markStarted("c", { sessionId: "codex-1", sessionFile: "codex:codex-1" }, "codex");
  expect(sessions.running().map((row) => row.id).sort()).toEqual(["c", "s"]);
});

it("consumes scoped capabilities only once", () => {
  const db = new Database(":memory:");
  migrate(db);
  const capabilities = new CapabilityRepository(db, "admin_requests");
  const scope = { ownerId: 1n, chatId: -2n, threadId: 3, sessionId: "s" };
  const id = capabilities.create(scope, { action: "ban", user: 4 }, Date.now() + 1_000);
  expect(capabilities.consume(id, scope)).toEqual({ action: "ban", user: 4 });
  expect(() => capabilities.consume(id, scope)).toThrow("invalid or expired");
});
