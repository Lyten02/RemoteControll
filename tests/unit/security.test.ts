import { mkdtemp, mkdir, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { authorizeUpdate } from "../../src/security/ownerPolicy.js";
import { resolveAllowedDestination, resolveAllowedExistingPath } from "../../src/security/pathPolicy.js";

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

it("rejects destinations whose nearest ancestor escapes through a link", async () => {
  const base = await mkdtemp(join(tmpdir(), "omp-link-"));
  const root = join(base, "root");
  const outside = join(base, "outside");
  await mkdir(root);
  await mkdir(outside);
  await symlink(outside, join(root, "escape"), process.platform === "win32" ? "junction" : "dir");
  await expect(resolveAllowedDestination(join(root, "escape", "new.txt"), [root])).rejects.toThrow("outside");
});
