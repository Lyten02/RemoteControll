import { createE2eRuntime, type E2eRuntime } from "./harness.js";

let runtime: E2eRuntime | undefined;
afterEach(async () => { await runtime?.close(); runtime = undefined; });

it("parses a batch and executes it through the persistent General context queue", async () => {
  runtime = await createE2eRuntime();
  await runtime.callback("general:project:p");
  await runtime.callback("inbox:add");
  await runtime.callback("tasks:parse:list");
  await runtime.update("- first task\n- second task");
  const tasks = runtime.inbox.listTasks({ statuses: ["inbox"], limit: 10, offset: 0 });
  expect(tasks.map((task) => task.title)).toEqual(["first task", "second task"]);
  await runtime.callback(`batch:enqueue:${tasks[0]!.batchId!}`);
  await runtime.waitFor(() => runtime!.inbox.listTasks({ statuses: ["completed"], limit: 10, offset: 0 }).length === 2);
  expect(runtime.sessions.byGeneral("-1001", "p")?.threadId).toBeNull();
});

it("routes one persisted Inbox task into a newly created topic", async () => {
  runtime = await createE2eRuntime();
  await runtime.callback("inbox:add"); await runtime.callback("tasks:parse:list"); await runtime.update("- isolated task");
  const task = runtime.inbox.listTasks({ statuses: ["inbox"], limit: 1, offset: 0 })[0]!;
  await runtime.callback(`task:project:${task.id}:p`);
  await runtime.callback(`task:new:${task.id}`);
  await runtime.waitFor(() => runtime!.inbox.find(task.id)?.status === "completed");
  expect(runtime.inbox.find(task.id)).toMatchObject({ route: "new_topic", projectId: "p" });
  expect(runtime.sessions.listProject("p").some((row) => row.threadId !== null)).toBe(true);
});

it("retries a topic whose OMP process failed during startup", async () => {
  runtime = await createE2eRuntime(); runtime.scenario = "crash-before-ready";
  await runtime.update("/newchat p Retry");
  await runtime.waitFor(() => runtime!.sessions.find("-1001:50")?.state === "failed");
  runtime.scenario = "normal"; await runtime.callback("session:retry:-1001:50", 50);
  await runtime.waitFor(() => runtime!.sessions.find("-1001:50")?.state === "idle");
});
it("paginates and searches the existing project card convention", async () => {
  runtime = await createE2eRuntime(); const now = Date.now();
  for (let index = 0; index < 11; index += 1) runtime.projects.create({
    id: `extra-${index}`, displayName: index === 7 ? "Needle Project" : `Project ${index}`,
    canonicalPath: `${runtime.project}/extra-${index}`, origin: "existing",
    createdAt: now + index, updatedAt: now + index, archivedAt: null,
  });
  await runtime.callback("projects:page:1");
  expect(runtime.api.calls.some((call) => call.method === "editMessageText" &&
    String(call.payload.text).includes("Проекты · 12"))).toBe(true);
  await runtime.callback("projects:search"); await runtime.update("Needle");
  expect(runtime.api.calls.some((call) => call.method === "sendMessage" &&
    String(call.payload.text).includes("Needle Project"))).toBe(true);
});
it("applies a batch action beyond the first hundred persisted tasks", async () => {
  runtime = await createE2eRuntime(); await runtime.callback("inbox:add"); await runtime.callback("tasks:parse:list");
  await runtime.update(Array.from({ length: 101 }, (_, index) => `- t${index}`).join("\n"));
  const tasks = runtime.inbox.listTasks({ statuses: ["inbox"], limit: 200, offset: 0 });
  expect(tasks).toHaveLength(101); await runtime.callback(`batch:cancel:${tasks[0]!.batchId!}`);
  expect(runtime.inbox.listTasks({ statuses: ["cancelled"], limit: 200, offset: 0 })).toHaveLength(101);
});

it("opens persisted pages and leaves Distribute pending until a route is chosen", async () => {
  runtime = await createE2eRuntime(); await runtime.callback("inbox:add"); await runtime.callback("tasks:parse:list");
  await runtime.update(Array.from({ length: 21 }, (_, index) => `- pending-${index}`).join("\n"));
  const tasks = runtime.inbox.listTasks({ statuses: ["inbox"], limit: 30, offset: 0 });
  await runtime.callback(`batch:distribute:${tasks[0]!.batchId!}`);
  expect(runtime.inbox.listTasks({ statuses: ["inbox"], limit: 30, offset: 0 })).toHaveLength(21);
  await runtime.callback("inbox:filter:unassigned:1");
  expect(JSON.stringify(runtime.api.calls.at(-1)?.payload)).toContain("pending-20");
  await runtime.callback(`task:open:${tasks[0]!.id}`);
  expect(JSON.stringify(runtime.api.calls.at(-1)?.payload)).toContain("pending-0");
  await runtime.callback(`task:defer:${tasks[0]!.id}`);
  expect(runtime.inbox.find(tasks[0]!.id)?.status).toBe("inbox");
  expect(JSON.stringify(runtime.api.calls.at(-1)?.payload)).toContain("Task Inbox");
});

it("reopens, reroutes, and cancels a persisted failed task", async () => {
  runtime = await createE2eRuntime(); await runtime.callback("general:project:p");
  await runtime.callback("inbox:add"); await runtime.callback("tasks:parse:list");
  await runtime.update("- failed-route"); const task = runtime.inbox.listTasks({ statuses: ["inbox"], limit: 1, offset: 0 })[0]!;
  const targetSessionId = runtime.sessions.byGeneral("-1001", "p")!.id;
  runtime.inbox.assignAndEnqueue(task.id, { projectId: "p", route: "general_context",
    targetSessionId }, Date.now()); runtime.inbox.start(task.id, Date.now());
  runtime.inbox.fail(task.id, "missing target", Date.now());
  await runtime.callback(`task:project:${task.id}:p`);
  expect(runtime.inbox.find(task.id)).toMatchObject({ status: "inbox", route: "unassigned", projectId: "p" });
  await runtime.callback(`task:cancel:${task.id}`); expect(runtime.inbox.find(task.id)?.status).toBe("cancelled");
});
