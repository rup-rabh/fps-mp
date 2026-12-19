/**
 * Network boundary. Game code only sees `NetworkInterface`:
 *  - `RoomNetwork`: native WebSocket (auto-reconnecting) to /ws/<ROOM> on the
 *    same origin as the page, served by the Node server (server/index.ts).
 *  - `OfflineNetwork`: no-op, used by Offline Practice.
 */
import { decode, encode, type ClientMsg, type ServerMsg } from './protocol';

const PING_INTERVAL_MS = 2000;
const RTT_WINDOW = 5; // min over the last ~10 s
const SLOW_CONNECT_MS = 2000; // longer than this → probably a sleeping (cold) server
const RETRY_BASE_MS = 1000;
const HANDSHAKE_TIMEOUT_MS = 20_000; // a stalled handshake is abandoned and retried
const RETRY_MAX_MS = 5000;

/** 'waking': handshake slow / retrying — the server is probably cold-starting. */
export type NetStatus = 'idle' | 'connecting' | 'waking' | 'open' | 'closed';

export interface NetworkInterface {
  readonly status: NetStatus;
  /** Round-trip time in ms: min of recent ping/pong samples. */
  readonly rtt: number;
  readonly stats: { sent: number; received: number };
  connect(room: string, name: string): void;
  disconnect(): void;
  send(msg: ClientMsg): void;
  /** Binary hot path (13-byte moves). */
  sendBinary(buf: ArrayBuffer): void;
  onMessage(cb: (m: ServerMsg) => void): () => void;
  /** Binary frames (snapshots), with the local arrival time stamped before any parsing. */
  onBinary(cb: (buf: ArrayBuffer, arrival: number) => void): () => void;
  /** Total remote render delay, reported with pings (server-side lag compensation). */
  interpMs: number;
  onStatus(cb: (s: NetStatus) => void): () => void;
}

abstract class NetworkBase implements NetworkInterface {
  status: NetStatus = 'idle';
  rtt = 0;
  readonly stats = { sent: 0, received: 0 };
  interpMs = 0;
  private msgCbs = new Set<(m: ServerMsg) => void>();
  private binCbs = new Set<(buf: ArrayBuffer, arrival: number) => void>();
  private statusCbs = new Set<(s: NetStatus) => void>();

  abstract connect(room: string, name: string): void;
  abstract disconnect(): void;
  abstract send(msg: ClientMsg): void;
  abstract sendBinary(buf: ArrayBuffer): void;

  onBinary(cb: (buf: ArrayBuffer, arrival: number) => void): () => void {
    this.binCbs.add(cb);
    return () => this.binCbs.delete(cb);
  }

  protected dispatchBinary(buf: ArrayBuffer, arrival: number): void {
    this.stats.received++;
    for (const cb of this.binCbs) cb(buf, arrival);
  }

  onMessage(cb: (m: ServerMsg) => void): () => void {
    this.msgCbs.add(cb);
    return () => this.msgCbs.delete(cb);
  }

  onStatus(cb: (s: NetStatus) => void): () => void {
    this.statusCbs.add(cb);
    return () => this.statusCbs.delete(cb);
  }

  protected setStatus(s: NetStatus): void {
    if (s === this.status) return;
    this.status = s;
    for (const cb of this.statusCbs) cb(s);
  }

  protected dispatch(m: ServerMsg): void {
    this.stats.received++;
    for (const cb of this.msgCbs) cb(m);
  }
}

export class OfflineNetwork extends NetworkBase {
  connect(): void { this.setStatus('open'); }
  disconnect(): void { this.setStatus('closed'); }
  send(): void { /* offline: nothing leaves the machine */ }
  sendBinary(): void { /* offline */ }
}

/** URL of a room socket on the same origin as the page (Vite proxies /ws in dev). */
/** Set by the lobby before joining: only used by the server when this join creates the room. */
export const joinPrefs = { public: false };

export function roomSocketUrl(room: string, clientId: string): string {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  return `${proto}://${location.host}/ws/${encodeURIComponent(room)}?id=${encodeURIComponent(clientId)}&pub=${joinPrefs.public ? 1 : 0}`;
}

/** Native WebSocket to /ws/<ROOM> with automatic reconnect (capped exponential backoff). */
export class RoomNetwork extends NetworkBase {
  /** Stable per-tab id so a reconnect keeps the same player (team, score). */
  readonly clientId = crypto.randomUUID();
  private socket: WebSocket | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private slowTimer: ReturnType<typeof setTimeout> | null = null;
  private rttSamples: number[] = [];
  private attempt = 0;
  private downSince = 0; // when we last stopped being connected (cold-start timer)
  private room = '';
  private name = '';

  connect(room: string, name: string): void {
    this.disconnect();
    this.room = room;
    this.name = name;
    this.rttSamples = [];
    this.rtt = 0;
    this.attempt = 0;
    this.downSince = performance.now();
    this.pingTimer = setInterval(() => this.ping(), PING_INTERVAL_MS);
    this.open();
  }

  disconnect(): void {
    for (const t of [this.retryTimer, this.slowTimer]) if (t) clearTimeout(t);
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = this.retryTimer = this.slowTimer = null;
    const s = this.socket;
    this.socket = null;
    if (s) {
      s.onopen = s.onclose = s.onmessage = s.onerror = null;
      s.close();
      this.setStatus('closed');
    }
  }

  send(msg: ClientMsg): void {
    if (this.status === 'open') this.sendRaw(msg);
  }

  sendBinary(buf: ArrayBuffer): void {
    if (this.status !== 'open' || this.socket?.readyState !== WebSocket.OPEN) return;
    this.socket.send(buf);
    this.stats.sent++;
  }

  /**
   * One connection attempt. Render free instances sleep: their proxy may hold the
   * handshake for 30–50 s or refuse it while booting. Either way, once we've been
   * disconnected for SLOW_CONNECT_MS the status becomes 'waking' (and stays so across
   * retries); failed / stalled attempts retry with capped backoff, forever.
   */
  private open(): void {
    this.setStatus(this.downFor() >= SLOW_CONNECT_MS ? 'waking' : 'connecting');
    const socket = new WebSocket(roomSocketUrl(this.room, this.clientId));
    socket.binaryType = 'arraybuffer'; // snapshots arrive as ArrayBuffer, no Blob round trip
    this.socket = socket;
    this.armSlowTimer();
    const stall = setTimeout(() => { if (this.socket === socket && this.status !== 'open') socket.close(); }, HANDSHAKE_TIMEOUT_MS);
    socket.onopen = () => {
      clearTimeout(stall);
      if (this.slowTimer) clearTimeout(this.slowTimer);
      this.attempt = 0;
      this.setStatus('open');
      this.sendRaw({ t: 'join', name: this.name }); // re-sent after every reconnect
      this.ping();
    };
    socket.onmessage = (ev: MessageEvent) => {
      const receivedAt = performance.now(); // stamp first, before any parsing / game work
      if (ev.data instanceof ArrayBuffer) return this.dispatchBinary(ev.data, receivedAt);
      const m = decode<ServerMsg>(ev.data);
      if (!m) return;
      if (m.t === 'pong') this.addRttSample(receivedAt - m.ts);
      this.dispatch(m);
    };
    socket.onclose = () => {
      clearTimeout(stall);
      if (this.socket !== socket) return;
      if (this.slowTimer) clearTimeout(this.slowTimer);
      this.socket = null;
      if (this.status === 'open') this.downSince = performance.now(); // dropped mid-game
      this.setStatus(this.downFor() >= SLOW_CONNECT_MS ? 'waking' : 'connecting');
      this.armSlowTimer(); // the 2 s mark may pass while we wait to retry
      const delay = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** this.attempt++);
      this.retryTimer = setTimeout(() => this.open(), delay);
    };
  }

  /** Flip to 'waking' exactly when we've been down for SLOW_CONNECT_MS (if still not open). */
  private armSlowTimer(): void {
    if (this.slowTimer) clearTimeout(this.slowTimer);
    this.slowTimer = setTimeout(() => {
      if (this.status !== 'open' && this.status !== 'closed') this.setStatus('waking');
    }, Math.max(0, SLOW_CONNECT_MS - this.downFor()));
  }

  private downFor(): number {
    return performance.now() - this.downSince;
  }

  /**
   * RTT = min of the last few ping/pong samples. Pings are sent from a timer and stamped
   * in the socket handler, never in requestAnimationFrame; but a pong that arrives while a
   * long frame is rendering still waits for the main thread, which only ever ADDS delay.
   * Taking the minimum filters that out, so a low-FPS laptop doesn't show inflated ping.
   */
  private addRttSample(sample: number): void {
    if (!(sample >= 0) || sample > 10_000) return;
    this.rttSamples.push(sample);
    if (this.rttSamples.length > RTT_WINDOW) this.rttSamples.shift();
    this.rtt = Math.min(...this.rttSamples);
  }

  private ping(): void {
    this.send({ t: 'ping', ts: performance.now(), rtt: Math.round(this.rtt), interp: Math.round(this.interpMs) || undefined });
  }

  private sendRaw(msg: ClientMsg): void {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    this.socket.send(encode(msg));
    this.stats.sent++;
  }
}
