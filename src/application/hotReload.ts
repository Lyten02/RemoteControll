import { spawn } from "node:child_process";

const BUILD_TIMEOUT_MS = 5 * 60_000;
const OUTPUT_LIMIT = 8_000;

export const HOT_RELOAD_EXIT_CODE = 75;

function appendOutput(current: string, chunk: string): string {
  const combined = current + chunk;
  return combined.length <= OUTPUT_LIMIT ? combined : combined.slice(-OUTPUT_LIMIT);
}

export class HotReloadService {
  constructor(private readonly cwd: string, private readonly requestRestart: () => void) {}

  build(): Promise<void> {
    return new Promise((resolve, reject) => {
      const windows = process.platform === "win32";
      const executable = windows ? (process.env.ComSpec ?? "cmd.exe") : "corepack";
      const args = windows ? ["/d", "/s", "/c", "corepack pnpm run build"] : ["pnpm", "run", "build"];
      const child = spawn(executable, args, {
        cwd: this.cwd, shell: false, windowsHide: true, stdio: ["ignore", "ignore", "pipe"],
      });
      let stderr = "";
      child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr = appendOutput(stderr, chunk); });
      const timeout = setTimeout(() => {
        child.kill();
        reject(new Error("Сборка hot-reload превысила 5 минут. Текущий бот продолжает работу."));
      }, BUILD_TIMEOUT_MS);
      timeout.unref();
      child.once("error", (error) => { clearTimeout(timeout); reject(error); });
      child.once("exit", (code) => {
        clearTimeout(timeout);
        if (code === 0) resolve();
        else reject(new Error(`Сборка hot-reload завершилась с кодом ${code}. Текущий бот продолжает работу.${stderr.trim() ? `\n${stderr.trim()}` : ""}`));
      });
    });
  }

  restart(): void { this.requestRestart(); }
}
