import { mkdtemp, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { authorizeUpdate } from "../../src/security/ownerPolicy.js";
import { resolveAllowedDestination, resolveAllowedExistingDirectory, resolveAllowedExistingPath } from "../../src/security/pathPolicy.js";
import { attachmentDirectory, excludeAttachmentDirectory } from "../../src/security/attachmentPath.js";

it("authorizes only the configured owner", () => {
  expect(authorizeUpdate(42n)).toEqual({ authorized: false, reason: "senderless" });
  expect(authorizeUpdate(42n, 7n)).toEqual({ authorized: false, reason: "not_owner" });
  expect(authorizeUpdate(42n, 42n)).toEqual({ authorized: true });
});

it("contains existing paths and new destinations", async () => {
  const base = await mkdtemp(join(tmpdir(), "omp-path-"));
  const root = join(base, "root with space");
  const outside = join(base, "outside");
  await mkdir(root);
  await mkdir(outside);
  await writeFile(join(root, "inside.txt"), "ok");
  await expect(resolveAllowedExistingPath(join(root, "inside.txt"), [root])).resolves.toContain("inside.txt");
  await expect(resolveAllowedExistingPath(outside, [root])).rejects.toThrow("outside");
  await expect(resolveAllowedDestination(join(root, "新", "file.txt"), [root])).resolves.toContain("file.txt");
});

it("validates that existing paths are directories and confined to roots", async () => {
  const base = await mkdtemp(join(tmpdir(), "omp-dir-"));
  const root = join(base, "root");
  const outside = join(base, "outside");
  const subDir = join(root, "project-dir");
  await mkdir(root);
  await mkdir(outside);
  await mkdir(subDir);
  await writeFile(join(root, "file.txt"), "content");

  // Valid directory within root succeeds
  await expect(resolveAllowedExistingDirectory(subDir, [root])).resolves.toContain("project-dir");

  // Regular file is rejected with "Path is not a directory"
  await expect(resolveAllowedExistingDirectory(join(root, "file.txt"), [root])).rejects.toThrow("Path is not a directory");

  // Directory outside root is rejected
  await expect(resolveAllowedExistingDirectory(outside, [root])).rejects.toThrow("outside");

  // Non-existent directory throws ENOENT
  await expect(resolveAllowedExistingDirectory(join(root, "non-existent"), [root])).rejects.toThrow();
});

it("rejects destinations whose nearest ancestor escapes through a link", async () => {
  const base = await mkdtemp(join(tmpdir(), "omp-link-"));
  const root = join(base, "root");
  const outside = join(base, "outside");
  await mkdir(root);
  await mkdir(outside);
  await symlink(outside, join(root, "escape"), process.platform === "win32" ? "junction" : "dir");
  await expect(resolveAllowedDestination(join(root, "escape", "new.txt"), [root])).rejects.toThrow("outside");
});

it("rejects attachmentDirectory when .omp-telegram escapes through a junction", async () => {
  const base = await mkdtemp(join(tmpdir(), "omp-attach-"));
  const root = join(base, "root");
  const outside = join(base, "outside");
  await mkdir(root);
  await mkdir(outside);
  await symlink(outside, join(root, ".omp-telegram"), process.platform === "win32" ? "junction" : "dir");
  await expect(attachmentDirectory(root, "session-1", 123n, [root])).rejects.toThrow("outside");
});

it("safely confines excludeAttachmentDirectory and avoids writing to external junction target", async () => {
  const base = await mkdtemp(join(tmpdir(), "omp-exclude-"));
  const root = join(base, "root");
  const outside = join(base, "outside");
  await mkdir(root);
  await mkdir(outside);
  await mkdir(join(root, ".git"));
  // .git/info points to outside directory via junction/symlink
  await symlink(outside, join(root, ".git", "info"), process.platform === "win32" ? "junction" : "dir");
  await excludeAttachmentDirectory(root, true, [root]);
  // Outside directory should NOT have exclude created
  const outsideExcludeExists = await readFile(join(outside, "exclude"), "utf8").then(() => true, () => false);
  expect(outsideExcludeExists).toBe(false);
  // Instead, project's own .gitignore inside root should have been used
  const gitignoreContent = await readFile(join(root, ".gitignore"), "utf8");
  expect(gitignoreContent).toContain(".omp-telegram/");
});
