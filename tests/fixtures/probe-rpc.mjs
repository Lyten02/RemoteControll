import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
const child = spawn("omp", ["--mode", "rpc", "--thinking", "medium", "--approval-mode", "write", "--max-time", "3600s"], { cwd: process.cwd(), shell: false });
const lines = createInterface({ input: child.stdout });
const timer = setTimeout(() => { console.error("timeout"); child.kill(); }, 15_000);
let negotiated = false;
for await (const line of lines) {
  const frame = JSON.parse(line);
  if (frame.type === "ready") child.stdin.write(JSON.stringify({ id: "n", type: "negotiate_protocol", protocolVersion: 2 }) + "\n");
  if (frame.type === "response" && frame.id === "n" && !negotiated) { negotiated = true; child.stdin.write(JSON.stringify({ id: "s", type: "get_state" }) + "\n"); }
  if (frame.type === "response" && frame.id === "s") {
    console.log(JSON.stringify({ keys: Object.keys(frame.data ?? {}), sessionId: frame.data?.sessionId,
      sessionFile: frame.data?.sessionFile, sessionPath: frame.data?.sessionPath }));
    clearTimeout(timer); child.stdin.end(); break;
  }
}
