import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";

async function sourceFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
  const nested = await Promise.all(entries.map(async (entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  }));
  return nested.flat();
}

const failures = [];
for (const file of await sourceFiles("src")) {
  const content = await readFile(file, "utf8");
  const lines = content === "" ? 0 : content.split(/\r?\n/).length;
  if (lines > 150) failures.push(`${relative(".", file)}: ${lines}`);
  const imports = content.match(/^import\b/gm)?.length ?? 0;
  const isCompositionRoot = relative(".", file).replaceAll("\\", "/") === "src/main.ts";
  if (imports > 15 && !isCompositionRoot) failures.push(`${relative(".", file)}: ${imports} static dependencies`);
}
if (failures.length) {
  console.error(failures.join("\n"));
  process.exitCode = 1;
}
