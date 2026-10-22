import { lstat, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve } from "node:path";

function contains(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

async function canonicalRoots(roots: readonly string[]): Promise<string[]> {
  return Promise.all(roots.map((root) => realpath(resolve(root))));
}

export async function resolveAllowedExistingPath(
  input: string,
  roots: readonly string[],
): Promise<string> {
  const candidate = await realpath(resolve(input));
  const allowed = await canonicalRoots(roots);
  if (!allowed.some((root) => contains(root, candidate))) throw new Error("Path is outside configured roots");
  return candidate;
}

export async function resolveAllowedExistingDirectory(
  input: string,
  roots?: readonly string[],
): Promise<string> {
  if (!roots || roots.length === 0) {
    try {
      const candidate = await realpath(resolve(input));
      const fileStat = await stat(candidate);
      if (!fileStat.isDirectory()) throw new Error("Path is not a directory");
      return candidate;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return input;
      throw error;
    }
  }
  const candidate = await resolveAllowedExistingPath(input, roots);
  const fileStat = await stat(candidate);
  if (!fileStat.isDirectory()) throw new Error("Path is not a directory");
  return candidate;
}

async function nearestExisting(input: string): Promise<{ ancestor: string; suffix: string[] }> {
  let current = resolve(input);
  const suffix: string[] = [];
  for (;;) {
    try {
      await lstat(current);
      return { ancestor: current, suffix };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const parent = dirname(current);
      if (parent === current) throw new Error("Destination has no existing ancestor");
      suffix.unshift(current.slice(parent.length + (parent.endsWith("\\") ? 0 : 1)));
      current = parent;
    }
  }
}

export async function resolveAllowedDestination(
  input: string,
  roots: readonly string[],
): Promise<string> {
  const { ancestor, suffix } = await nearestExisting(input);
  const canonicalAncestor = await realpath(ancestor);
  const allowed = await canonicalRoots(roots);
  if (!allowed.some((root) => contains(root, canonicalAncestor))) throw new Error("Path is outside configured roots");
  return resolve(canonicalAncestor, ...suffix);
}
