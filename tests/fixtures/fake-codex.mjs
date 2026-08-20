const args = process.argv.slice(2);
const resume = args.includes("resume");
const threadIndex = resume ? args.findIndex((value) => value === "resume") + 6 : -1;
const threadId = resume && threadIndex > 0 ? args[threadIndex] : "codex-thread-1";
console.log(JSON.stringify({ type: "thread.started", thread_id: threadId }));
console.log(JSON.stringify({ type: "turn.started" }));
console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: JSON.stringify({
  text: "done", attachments: [{ path: "output.png", mimeType: "image/png" }],
}) } }));
console.log(JSON.stringify({ type: "turn.completed", usage: {} }));
