import { resolve } from "node:path";
import { RpcOmpAdapter } from "../../src/omp/rpcAdapter.js";
import { OmpSupervisor } from "../../src/omp/supervisor.js";


it("starts a JSONL child, persists identity, prompts, and closes", async () => {
  class FixtureSupervisor extends OmpSupervisor {
    override async spawn() {
      const { spawn } = await import("node:child_process");
      const child = spawn(process.execPath, [resolve("tests/fixtures/fake-omp.mjs")],
        { shell: false, stdio: ["pipe", "pipe", "pipe"] });
      this.child = child;
      child.once("exit", (code, signal) => this.emit("exit", { code, signal }));
      return child;
    }
  }
  const adapter = new RpcOmpAdapter("node", new FixtureSupervisor());
  const state = await adapter.start({ cwd: process.cwd(), thinking: "medium", maxTimeMs: 1_000 });
  expect(state).toMatchObject({ sessionId: "session-1", sessionFile: "session.jsonl", childPid: expect.any(Number) as number });
  await expect(adapter.prompt(["hello"])).resolves.toEqual({ accepted: true });
  await adapter.close();
});
