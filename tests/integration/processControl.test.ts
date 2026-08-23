import { spawn } from "node:child_process";
import { once } from "node:events";
import { inspectProcess, sameProcess, terminateProcessTree } from "../../src/application/processControl.js";

jest.setTimeout(30_000);

it("identifies a spawned process and terminates its complete tree", async () => {
  const program = `const {spawn}=require('node:child_process');` +
    `const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});` +
    `console.log(child.pid);setInterval(()=>{},1000);`;
  const parent = spawn(process.execPath, ["-e", program], {
    detached: process.platform !== "win32", stdio: ["ignore", "pipe", "ignore"], windowsHide: true,
  });
  const parentPid = parent.pid; if (parentPid === undefined) throw new Error("Parent process has no PID");
  const exited = once(parent, "exit");
  parent.stdout.setEncoding("utf8");
  const childPid = Number(String((await once(parent.stdout, "data"))[0]).trim());
  try {
    const identity = await inspectProcess(parentPid);
    expect(identity).toBeDefined();
    expect(sameProcess(identity, { ...identity!, sessionIdentity: "smoke",
      daemonInstanceId: "test" })).toBe(true);
    await terminateProcessTree(parentPid, 500);
    expect(await inspectProcess(parentPid)).toBeUndefined();
    expect(await inspectProcess(childPid)).toBeUndefined();
  } finally {
    if (await inspectProcess(parentPid)) await terminateProcessTree(parentPid, 100);
    await exited; parent.stdout.destroy();
  }
});
