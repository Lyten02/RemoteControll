import { constants, createReadStream } from "node:fs";
import { copyFile, realpath, rename, rm, stat } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { extname, isAbsolute, join, relative } from "node:path";
import { createInterface } from "node:readline";
import type {
  ForkSourceSession,
  SessionForkDependencies,
  SessionForkInput,
} from "./sessionFork.js";

interface StableStat {
  dev: bigint;
  ino: bigint;
  size: bigint;
  mtimeNs: bigint;
  ctimeNs: bigint;
}

export interface ValidatedFork {
  source: ForkSourceSession;
  canonicalSource: string;
  sourceBefore: StableStat;
  destinationDirectory: string;
}

export interface ForkSnapshot {
  snapshotPath: string;
  temporaryPath: string;
}

function contains(root: string, candidate: string): boolean {
  const path = relative(root, candidate);
  return path === "" || (!path.startsWith("..") && !isAbsolute(path));
}

function sameStat(left: StableStat, right: StableStat): boolean {
  return left.dev === right.dev && left.ino === right.ino && left.size === right.size &&
    left.mtimeNs === right.mtimeNs && left.ctimeNs === right.ctimeNs;
}

async function assertSnapshotIdentity(path: string, sessionId: string): Promise<void> {
  const stream = createReadStream(path, { encoding: "utf8" });
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      if (!line.trim()) continue;
      let value: unknown;
      try { value = JSON.parse(line); }
      catch { throw new Error("Source session file has an invalid JSONL header"); }
      if (!value || typeof value !== "object" || Array.isArray(value))
        throw new Error("Source session file has an invalid JSONL header");
      const header = value as { type?: unknown; id?: unknown };
      if (header.type !== "session" || header.id !== sessionId)
        throw new Error("Source session ID does not match its JSONL file");
      return;
    }
    throw new Error("Source session file is empty");
  } finally {
    lines.close();
    stream.destroy();
  }
}

export async function validateFork(dependencies: SessionForkDependencies,
  input: SessionForkInput): Promise<ValidatedFork> {
  const source = await dependencies.getSource(input.sourceLogicalSessionId);
  if (!source) throw new Error(`Source session ${input.sourceLogicalSessionId} was not found`);
  if (source.logicalSessionId !== input.sourceLogicalSessionId || source.ompSessionId !== input.sourceOmpSessionId)
    throw new Error("Source session identity mismatch");
  if (source.state === "running" || source.state === "starting" || source.activeTurnId)
    throw new Error("Source session has an active turn and cannot be forked");
  if (!input.forkId || !input.title.trim()) throw new Error("Fork ID and title are required");
  const [canonicalSource, requestedSource] = await Promise.all([
    realpath(source.sessionFile), realpath(input.sourceSessionFile),
  ]);
  if (canonicalSource !== requestedSource) throw new Error("Source session file mismatch");
  if (extname(canonicalSource).toLowerCase() !== ".jsonl") throw new Error("Source session file must be JSONL");
  if (!await dependencies.isAllowedSourcePath(canonicalSource, source))
    throw new Error("Source session file is outside allowed roots");
  const sourceBefore = await stat(canonicalSource, { bigint: true });
  if (!sourceBefore.isFile()) throw new Error("Source session path is not a file");
  await assertSnapshotIdentity(canonicalSource, source.ompSessionId);
  const [snapshotRoot, destinationDirectory] = await Promise.all([
    realpath(dependencies.snapshotRoot), realpath(input.destinationDirectory),
  ]);
  if (!contains(snapshotRoot, destinationDirectory)) throw new Error("Fork destination is outside the snapshot root");
  return { source, canonicalSource, sourceBefore, destinationDirectory };
}

export async function stableCopy(validated: ValidatedFork,
  move: (source: string, destination: string) => Promise<void> = rename): Promise<ForkSnapshot> {
  const token = randomUUID();
  const snapshotPath = join(validated.destinationDirectory, `fork-${token}.jsonl`);
  const temporaryPath = join(validated.destinationDirectory, `.${token}.${randomUUID()}.tmp`);
  await copyFile(validated.canonicalSource, temporaryPath, constants.COPYFILE_EXCL);
  try {
    const [sourceAfter, temporaryStat] = await Promise.all([
      stat(validated.canonicalSource, { bigint: true }), stat(temporaryPath, { bigint: true }),
    ]);
    if (!sameStat(validated.sourceBefore, sourceAfter) || temporaryStat.size !== validated.sourceBefore.size)
      throw new Error("Source session changed while its fork snapshot was copied");
    await move(temporaryPath, snapshotPath);
    return { snapshotPath, temporaryPath };
  } catch (error) {
    await rm(temporaryPath, { force: true }).catch(() => undefined);
    throw error;
  }
}
