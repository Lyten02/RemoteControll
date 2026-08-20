import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OutboundAttachmentSender } from "../../src/telegram/outboundAttachment.js";

it("sends png files as photos to the bound topic", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-out-")); const path = join(root, "image.png"); await writeFile(path, "png");
  const calls: unknown[][] = []; const api = { sendPhoto: (...args: unknown[]) => { calls.push(args); return Promise.resolve({}); } };
  const result = await new OutboundAttachmentSender(api as never).send({ operation: "send_media", path: "image.png", caption: "Фото" }, root, "-1001", 45);
  expect(calls).toHaveLength(1); expect(calls[0]?.[0]).toBe("-1001"); expect(calls[0]?.[2]).toMatchObject({ message_thread_id: 45, caption: "Фото" });
  expect(result).toContain("sha256");
});
it("rejects files outside the project root", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-root-")); const outside = join(tmpdir(), `outside-${Date.now()}.txt`); await writeFile(outside, "secret");
  await expect(new OutboundAttachmentSender({} as never).send({ operation: "send_media", path: outside }, root, "-1", 2)).rejects.toThrow("outside");
});
