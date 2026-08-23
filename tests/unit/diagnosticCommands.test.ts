import { DiagnosticCommands } from "../../src/telegram/diagnosticCommands.js";

const config = { ompExecutable: "omp-bin", dataDir: ".data" } as never;

it("shows OMP and every active session in the selected chat", async () => {
  const run = jest.fn(() => Promise.resolve("omp 17"));
  const sessions = { active: () => [
    { chatId: "-1", title: "First topic", state: "idle" },
    { chatId: "-1", title: "Second topic", state: "running" },
    { chatId: "-2", title: "Other chat", state: "idle" },
  ] };
  const commands = new DiagnosticCommands(config, { list: () => [{}] } as never, sessions as never,
    { export: jest.fn() } as never, run);
  const result = await commands.status(-1n);
  expect(result.text).toContain("OMP:"); expect(result.text).toContain("First topic");
  expect(result.text).toContain("Second topic"); expect(result.text).not.toContain("Other chat");
  expect(run).toHaveBeenCalledWith("omp-bin", ["--version"]);
});

it("checks OMP availability and Telegram readiness", async () => {
  const run = jest.fn(() => Promise.resolve("omp 17"));
  const commands = new DiagnosticCommands(config, {} as never, {} as never,
    { export: jest.fn() } as never, run);
  const result = await commands.doctor("supergroup", true);
  expect(result.text).toContain("OMP: <b>доступен</b>"); expect(result.text).toContain("всё готово");
  expect(run).toHaveBeenCalledWith("omp-bin", ["--version"]);
});

it("runs OMP models, usage, and stats diagnostics", async () => {
  const run = jest.fn((_executable: string, args: string[]) => Promise.resolve(
    args[0] === "models" ? JSON.stringify([]) : JSON.stringify({}),
  ));
  const commands = new DiagnosticCommands(config, {} as never, {} as never,
    { export: jest.fn() } as never, run);
  await commands.models(); await commands.usage(); await commands.stats();
  expect(run.mock.calls).toEqual([
    ["omp-bin", ["models", "--json"]],
    ["omp-bin", ["usage", "--json"]],
    ["omp-bin", ["stats", "--json"]],
  ]);
});
