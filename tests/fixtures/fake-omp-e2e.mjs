import { appendFileSync, existsSync, watch, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { resolve } from "node:path";

const scenario = process.env.FAKE_OMP_SCENARIO ?? "normal";
const log = process.env.FAKE_OMP_LOG;
const emit = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const record = (value) => { if (log) appendFileSync(log, `${JSON.stringify({ pid: process.pid, ...value })}\n`); };
if (scenario === "crash-before-ready") process.exit(17);
const supported = scenario === "unsupported" ? [1] : [1, 2];
emit({ type: "ready", protocolVersion: 1, supportedProtocolVersions: supported,
  maxFrameBytes: ["small-frame", "oversized"].includes(scenario) ? 128 : 1048576, maxReassembledFrameBytes: 67108864 });
let sessionFile = process.env.FAKE_OMP_SESSION_FILE ?? resolve("session.jsonl");
const resumeIndex = process.argv.indexOf("--resume"); if (resumeIndex >= 0) sessionFile = resolve(process.argv[resumeIndex + 1]);
let sessionId = process.env.FAKE_OMP_SESSION_ID ?? `omp-${process.pid}`;
let answer = "E2E answer"; let waitingHostTool; let completedTurns = 0;
let provider = "openai"; let model = "gpt-default"; let thinkingLevel = "medium";
const response = (request, data = null, success = true, error) => emit({ type: "response", id: request.id, success, data, ...(error ? { error } : {}) });
function materialize(message) {
  const entries = [
    { type: "session", version: 3, id: sessionId, timestamp: new Date().toISOString(), cwd: process.cwd() },
    { type: "message", id: `u-${Date.now()}`, message: { role: "user", content: message } },
    { type: "message", id: `a-${Date.now()}`, message: { role: "assistant", content: answer } },
    { type: "agent_end", id: `end-${Date.now()}`, isTerminal: true },
  ];
  writeFileSync(sessionFile, `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`);
}
function finishPrompt(message) {
  completedTurns += 1; materialize(message); emit({ type: "text_delta", text: answer });
  emit({ type: "agent_end", isTerminal: true }); record({ event: "terminal" });
}
const lines = createInterface({ input: process.stdin });
for await (const line of lines) {
  let request;
  try { request = JSON.parse(line); } catch { continue; }
  record({ event: "request", type: request.type, request });
  if (request.type === "host_tool_result") {
    waitingHostTool = request; record({ event: "host_tool_result", result: request }); finishPrompt("host tool"); continue;
  }
  if (request.type === "negotiate_protocol") { response(request, { protocolVersion: 2 }); continue; }
  if (request.type === "set_host_tools") { response(request, { registered: true }); continue; }
  if (request.type === "get_state") {
    response(request, { sessionId, sessionFile, provider, model, thinkingLevel, tokensPerSecond: 25,
      contextUsage: { tokens: 1_000 + completedTurns * 500, contextWindow: 200_000,
        percent: (1_000 + completedTurns * 500) / 2_000 } }); continue;
  }
  if (request.type === "get_session_stats") {
    response(request, { sessionId, toolCalls: completedTurns * 2, premiumRequests: completedTurns,
      cost: completedTurns * 0.01, tokens: { input: completedTurns * 300, output: completedTurns * 100,
        reasoning: completedTurns * 50, cacheRead: 0, cacheWrite: 0, total: completedTurns * 450 },
      contextUsage: { tokens: 1_000 + completedTurns * 500, contextWindow: 200_000,
        percent: (1_000 + completedTurns * 500) / 2_000 } }); continue;
  }
  if (request.type === "get_available_models") {
    response(request, { models: [
      { provider: "anthropic", id: "claude-sonnet", name: "Claude Sonnet" },
      { provider: "openai", id: "gpt-5.6", name: "GPT 5.6" },
    ] }); continue;
  }
  if (request.type === "set_model") {
    provider = request.provider; model = request.modelId; response(request, { provider, model }); continue;
  }
  if (request.type === "set_thinking_level") {
    thinkingLevel = request.level; response(request, { thinkingLevel }); continue;
  }
  if (request.type === "switch_session") { sessionFile = resolve(request.sessionPath); response(request, { sessionId, sessionFile }); continue; }
  if (request.type === "new_session") {
    sessionId = `${process.env.FAKE_OMP_SESSION_ID ?? `omp-${process.pid}`}-reset-${Date.now()}`;
    sessionFile = resolve(`session-reset-${Date.now()}.jsonl`);
    response(request, { sessionId, sessionFile });
    continue;
  }
  if (request.type === "get_messages_page") {
    response(request, { messages: [{ message: { role: "assistant", content: [{ type: "text", text: answer }] } }] }); continue;
  }
  if (request.type === "abort") { response(request, { aborted: true }); record({ event: "aborted" }); continue; }
  if (request.type !== "prompt") { response(request); continue; }
  answer = process.env.FAKE_OMP_ANSWER ?? "E2E answer";
  response(request, { accepted: true, agentInvoked: true }); record({ event: "ack" });
  emit({ type: "agent_start" }); emit({ type: "agent_end", isTerminal: false });
  if (scenario === "timeout") continue;
  if (scenario === "malformed") { process.stdout.write("{malformed\n"); continue; }
  if (scenario === "oversized") { process.stdout.write(`${JSON.stringify({ type: "notice", text: "x".repeat(2048) })}\n`); continue; }
  if (scenario === "gate") {
    const release = process.env.FAKE_OMP_RELEASE_FILE;
    if (!release) throw new Error("Missing gate release file");
    const watcher = watch(resolve(release), { persistent: false }, () => { watcher.close(); finishPrompt(request.message); });
    continue;
  }
  if (scenario === "crash-after-ack") process.exit(18);
  if (scenario === "host-tool") {
    emit({ type: "host_tool_call", id: "tool-1", toolName: "telegram_send_attachment", arguments: JSON.parse(process.env.FAKE_HOST_TOOL_ARGS ?? "{}") });
    continue;
  }
  setImmediate(() => finishPrompt(request.message));
}
record({ event: "exit", waitingHostTool: Boolean(waitingHostTool), existed: existsSync(sessionFile) });
