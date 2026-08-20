import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
const file = process.argv[2]; if (!file) throw new Error("session path required");
const child = spawn("omp", ["--mode", "rpc", "--resume", file, "--max-time", "60s"], { cwd: process.cwd(), shell: false });
const lines = createInterface({ input: child.stdout });
for await (const line of lines) {
  const frame = JSON.parse(line);
  if (frame.type === "ready") child.stdin.write(JSON.stringify({ id: "n", type: "negotiate_protocol", protocolVersion: 2 }) + "\n");
  if (frame.id === "n") child.stdin.write(JSON.stringify({ id: "m", type: "get_messages_page", limit: 20 }) + "\n");
  if (frame.id === "m") { console.log(JSON.stringify(frame.data)); child.stdin.end(); break; }
}
