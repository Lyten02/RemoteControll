export interface ParseTasksOptions { paragraphs?: boolean }
export interface ParsedTask { title: string; body: string }

const marker = /^\s*(?:[-*]\s+(?:\[\s*\]\s*)?|\d+[.)]\s+)(.*)$/;
const markerOnly = /^\s*(?:(?:[-*]|\d+[.)])\s*(?:\[\s*\])?)?\s*$/;

function normalize(lines: string[]): ParsedTask | undefined {
  const body = lines.join("\n").trim();
  if (!body || markerOnly.test(body)) return undefined;
  const title = lines.find((line) => line.trim())?.trim();
  if (!title || markerOnly.test(title)) return undefined;
  return { title: title.slice(0, 120), body };
}

function parseList(input: string): ParsedTask[] {
  const tasks: ParsedTask[] = [];
  let current: string[] | undefined;
  const flush = (): void => {
    if (!current) return;
    const task = normalize(current);
    if (task) tasks.push(task);
    current = undefined;
  };
  for (const raw of input.replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n")) {
    const match = raw.match(marker);
    if (match) {
      flush();
      current = [match[1]!.trim()];
    } else if (current) {
      const line = raw.trim();
      if (line || current.at(-1) !== "") current.push(line);
    }
  }
  flush();
  return tasks;
}

export function parseTasks(input: string, options: ParseTasksOptions = {}): ParsedTask[] {
  if (!options.paragraphs) return parseList(input);
  return input.replaceAll("\r\n", "\n").replaceAll("\r", "\n")
    .split(/\n\s*\n+/)
    .map((paragraph) => normalize(paragraph.split("\n").map((line) => line.trim())))
    .filter((task): task is ParsedTask => task !== undefined);
}
