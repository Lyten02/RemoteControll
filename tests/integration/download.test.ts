import { createServer } from "node:http";
import { mkdtemp, mkdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { once } from "node:events";
import { TelegramFileGateway } from "../../src/telegram/fileGateway.js";

it("streams, hashes, and bounds inbound downloads", async () => {
  const png = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from("payload")]);
  const server = createServer((_request, response) => { response.writeHead(200); response.end(png); }).listen(0);
  await once(server, "listening");
  const address = server.address(); if (!address || typeof address === "string") throw new Error("No test server port");
  const root = await mkdtemp(join(tmpdir(), "omp-download-")); const project = join(root, "project"); await mkdir(project);
  const gateway = new TelegramFileGateway("redacted", 100, `http://127.0.0.1:${address.port}`);
  const file = await gateway.download({ fileId: "id", filePath: "a.png", filename: "../safe.png", mime: "image/png" },
    project, "-1004496697197:558:559", 1n, [root]);
  expect(file.name).toBe("safe.png"); expect(await readFile(file.path)).toEqual(png); expect(file.sha256).toHaveLength(64);
  expect(basename(dirname(dirname(file.path)))).toMatch(/^-1004496697197_558_559-[a-f0-9]{16}$/);
  server.close(); await once(server, "close");
});
