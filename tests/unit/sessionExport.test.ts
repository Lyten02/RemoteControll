import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { SessionExporter, type ExportFormat } from "../../src/application/sessionExport.js";
import type { TopicSessionRecord } from "../../src/persistence/sessions.js";

const config = (dataDir: string) => ({ dataDir, ompExecutable: "omp" }) as never;
const row = (sessionFile: string): TopicSessionRecord => ({ id: "-1:2", chatId: "-1",
  threadId: 2, projectId: "p", sessionId: "thread-1", sessionFile, title: "Topic", state: "idle",
  model: null, thinking: "medium", maxTime: 1000, childPid: null, processStartedAt: null,
  processSessionIdentity: null, processExecutable: null, daemonInstanceId: null, lastActivity: 1, lastError: null });

it("exports OMP JSONL as JSON and Markdown without invoking the HTML exporter", async () => {
  const directory = await mkdtemp(join(tmpdir(), "remote-omp-export-"));
  const source = join(directory, "session.jsonl");
  await writeFile(source, [
    JSON.stringify({ type: "message", message: { role: "user", content: "Hello" } }),
    JSON.stringify({ type: "message", message: { role: "assistant", content: "Ready <now>" } }),
  ].join("\n"));
  const command = jest.fn(() => Promise.resolve(""));
  const exporter = new SessionExporter(config(directory), command);
  for (const format of ["json", "markdown"] satisfies ExportFormat[]) {
    const result = await exporter.export(row(source), format);
    const content = await readFile(result.path, "utf8");
    expect(content).toContain("Hello"); expect(content).toContain("Ready <now>");
  }
  expect(command).not.toHaveBeenCalled();
});

it("runs the OMP HTML exporter in the managed exports directory", async () => {
  const directory = await mkdtemp(join(tmpdir(), "remote-omp-export-")); const source = join(directory, "session.jsonl");
  const filename = "omp-session-thread-1.html";
  const exported = join(directory, "exports", filename);
  await writeFile(source, `${JSON.stringify({ type: "message", message: { role: "user", content: "Hi" } })}\n`);
  const command = jest.fn(async (_executable: string, _args: string[], cwd: string) => {
    await writeFile(join(cwd, filename), "<html>OMP</html>");
    return `Exported to: ${filename}`;
  });
  const exporter = new SessionExporter(config(directory), command);
  await expect(exporter.export(row(source), "html")).resolves.toMatchObject({
    path: exported, filename,
  });
  expect(command).toHaveBeenCalledWith("omp", ["--export", source], join(directory, "exports"));
  expect(basename(exported)).toBe(filename);
  const markdown = await exporter.export(row(source), "markdown");
  expect(await readFile(markdown.path, "utf8")).toContain("Hi"); expect(command).toHaveBeenCalledTimes(1);
});

it("rejects a successful OMP export that did not create its reported file", async () => {
  const directory = await mkdtemp(join(tmpdir(), "remote-omp-export-")); const source = join(directory, "session.jsonl");
  await writeFile(source, "");
  const missing = join(directory, "missing.html");
  const exporter = new SessionExporter(config(directory), () => Promise.resolve(`Exported to: ${missing}`));
  await expect(exporter.export(row(source), "html"))
    .rejects.toThrow(`OMP не создал экспортированный HTML-файл: ${missing}`);
});
