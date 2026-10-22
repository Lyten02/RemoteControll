import type { SessionController } from "../application/sessionController.js";
import { COLLAB_PROTO, createCollabCredentials, validWriteToken, type CollabCredentials, type CollabLinks } from "./protocol.js";
import { readSessionSnapshot, unseenEntries } from "./sessionReplica.js";
import { CollabSocket } from "./socket.js";

const AGENT_EVENTS = new Set(["agent_start", "agent_end", "turn_start", "turn_end", "message_start", "message_update",
  "message_end", "tool_execution_start", "tool_execution_update", "tool_execution_end", "notice", "auto_compaction_start",
  "auto_compaction_end", "auto_retry_start", "auto_retry_end", "thinking_level_changed"]);
interface Frame { t?: unknown; [key: string]: unknown }
interface Peer { name: string; writable: boolean }

export class CollabHost {
  private credentials?: CollabCredentials;
  private socket: CollabSocket | undefined;
  private readonly peers = new Map<number, Peer>();
  private readonly seen = new Set<string>();
  private pollTimer: NodeJS.Timeout | undefined;
  private stopped = false;
  private streaming = false;
  private readonly commands = new Set<string>();
  private readonly commandQueue: string[] = [];
  constructor(private readonly sessionId: string, private readonly ompSessionId: string, private readonly sessionFile: string,
    private readonly cwd: string, private readonly title: string, private readonly sessions: SessionController,
    private readonly onClosed: () => void) {}

  async start(): Promise<CollabLinks> {
    if (this.stopped) throw new Error("Collab host was stopped");
    const snapshot = await this.snapshot();
    if (this.stopped) throw new Error("Collab host was stopped");
    for (const entry of snapshot.entries) this.seen.add(entry.id as string);
    this.credentials = await createCollabCredentials();
    if (this.stopped) throw new Error("Collab host was stopped");
    const socket = new CollabSocket(this.credentials.wsUrl, this.credentials.key, {
      onFrame: (frame, peerId) => void this.handleFrame(frame, peerId),
      onControl: (message) => this.handleControl(message),
      onClose: () => { if (!this.stopped) void this.stop("relay disconnected"); },
      onPeerError: (peerId, error) => this.handlePeerError(peerId, error),
    });
    this.socket = socket;
    try { await socket.connect(); }
    catch (error) { if (this.socket === socket) this.socket = undefined; socket.close(); throw error; }
    if (this.stopped) { if (this.socket === socket) this.socket = undefined; socket.close(); throw new Error("Collab host was stopped"); }
    this.pollTimer = setInterval(() => void this.replicateEntries(), 500);
    return { terminalLink: this.credentials.terminalLink, webLink: this.credentials.webLink };
  }

  links(): CollabLinks | undefined {
    return this.credentials ? { terminalLink: this.credentials.terminalLink, webLink: this.credentials.webLink } : undefined;
  }

  handleAgentEvent(event: unknown): void {
    if (!event || typeof event !== "object" || !("type" in event) || typeof event.type !== "string") return;
    if (event.type === "agent_start") this.streaming = true;
    if (event.type === "agent_end") this.streaming = false;
    if (AGENT_EVENTS.has(event.type)) this.socket?.send({ t: "event", event });
    if (event.type === "agent_start" || event.type === "agent_end" || event.type === "thinking_level_changed") void this.broadcastState();
  }

  stop(reason = "host stopped"): Promise<void> {
    const wasStopped = this.stopped; this.stopped = true;
    if (this.pollTimer) { clearInterval(this.pollTimer); this.pollTimer = undefined; }
    const socket = this.socket; this.socket = undefined;
    if (socket) { socket.send({ t: "bye", reason }); socket.close(); }
    this.peers.clear(); this.commands.clear(); this.commandQueue.length = 0;
    if (!wasStopped) this.onClosed();
    return Promise.resolve();
  }

  private handlePeerError(peerId: number, error: unknown): void {
    this.error(peerId, error instanceof Error ? error.message : "bad collab frame");
  }
  private rememberCommand(key: string): void {
    this.commands.add(key); this.commandQueue.push(key);
    if (this.commandQueue.length > 500) { const old = this.commandQueue.shift(); if (old) this.commands.delete(old); }
  }
  private async handleFrame(value: unknown, peerId: number): Promise<void> {
    if (!value || typeof value !== "object") return; const frame = value as Frame;
    const commandId = frame.id ?? frame.nonce ?? frame.commandId;
    if (typeof commandId === "string" || typeof commandId === "number") {
      const key = `${peerId}:${commandId}`;
      if (this.commands.has(key)) { this.error(peerId, "duplicate command rejected"); return; }
      this.rememberCommand(key);
    }
    if (frame.t === "hello") await this.welcome(frame, peerId);
    else if (frame.t === "prompt") this.prompt(frame, peerId);
    else if (frame.t === "abort") void this.abort(peerId);
  }

  private async welcome(frame: Frame, peerId: number): Promise<void> {
    if (frame.proto !== COLLAB_PROTO) { this.error(peerId, `protocol mismatch: host speaks v${COLLAB_PROTO}`); return; }
    const name = typeof frame.name === "string" ? frame.name.trim().slice(0, 64) || `guest-${peerId}` : `guest-${peerId}`;
    const writable = validWriteToken(this.credentials!.writeToken, frame.writeToken);
    this.peers.set(peerId, { name, writable });
    const snapshot = await this.snapshot(); const state = await this.buildState();
    this.socket?.send({ t: "welcome", proto: COLLAB_PROTO, header: snapshot.header, state, agents: [],
      entryCount: snapshot.entries.length, ...(writable ? {} : { readOnly: true }) }, peerId);
    for (let index = 0; index < snapshot.entries.length || index === 0; index += 100) {
      const entries = snapshot.entries.slice(index, index + 100);
      this.socket?.send({ t: "snapshot-chunk", entries, final: index + 100 >= snapshot.entries.length }, peerId);
      if (!snapshot.entries.length) break;
    }
    await this.broadcastState();
  }

  private prompt(frame: Frame, peerId: number): void {
    const peer = this.peers.get(peerId); if (!peer?.writable) { this.error(peerId, "prompting is disabled on a read-only link"); return; }
    if (typeof frame.text !== "string" || !frame.text.trim()) return;
    void this.sessions.acceptCollab(this.sessionId, frame.text, peer.name).catch((error) => this.error(peerId, `prompt failed: ${String(error)}`));
  }

  private async abort(peerId: number): Promise<void> {
    if (!this.peers.get(peerId)?.writable) { this.error(peerId, "interrupting is disabled on a read-only link"); return; }
    await this.sessions.abortCollab(this.sessionId).catch((error) => this.error(peerId, `abort failed: ${String(error)}`));
  }

  private handleControl(value: unknown): void {
    if (!value || typeof value !== "object") return; const frame = value as Frame;
    if (frame.t === "peer-left" && typeof frame.peer === "number") { this.peers.delete(frame.peer); void this.broadcastState(); }
  }

  private async replicateEntries(): Promise<void> {
    if (this.stopped) return;
    try { for (const entry of unseenEntries(await this.snapshot(), this.seen)) this.socket?.send({ t: "entry", entry }); }
    catch { await this.stop("session unavailable"); }
  }

  private snapshot() { return readSessionSnapshot(this.sessionFile,
    { sessionId: this.ompSessionId, cwd: this.cwd, title: this.title }); }

  private async buildState(): Promise<Record<string, unknown>> {
    const raw = await this.sessions.state(this.sessionId); const state = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
    return { isStreaming: this.streaming, queuedMessageCount: state.queuedMessageCount ?? 0,
      sessionName: state.sessionName ?? this.title, cwd: this.cwd, model: state.model, thinkingLevel: state.thinkingLevel,
      contextUsage: state.contextUsage, participants: [{ name: "Telegram host", role: "host" },
        ...[...this.peers.values()].map((peer) => ({ name: peer.name, role: "guest", ...(peer.writable ? {} : { readOnly: true }) }))] };
  }

  private async broadcastState(): Promise<void> { try { this.socket?.send({ t: "state", state: await this.buildState() }); } catch { /* Session close stops the host. */ } }
  private error(peerId: number, message: string): void { this.socket?.send({ t: "error", message }, peerId); }
}
