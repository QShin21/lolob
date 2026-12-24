import { applyPatch } from '../../shared/remote-patch';
import { REMOTE_PROTOCOL, type FromRemote, type RemoteErrorCode, type RemoteIceServer, type RemotePerson, type RemoteView, type SignalData, type ToRemote } from '../../shared/remote';

export type Self = Extract<ToRemote, { type: 'welcome' }>['self'];
export interface RemoteState {
  /** waiting: the main workstation stopped remote collaboration; the page looks for its return. */
  phase: 'idle' | 'connecting' | 'online' | 'reconnecting' | 'waiting' | 'ended';
  /** Consecutive attempts that did not reach the main workstation. */
  failures: number;
  end?: { code: RemoteErrorCode | 'left'; error: string };
  self?: Self;
  people: RemotePerson[];
  view?: RemoteView;
  engine: { ready: boolean; video: boolean; game: boolean };
  /** Increases when the main workstation changes this person's rights. */
  rightsChanged: number;
}
function stored(key: string) { try { return localStorage.getItem(key) ?? undefined; } catch { return undefined; } }
export class RemoteActionError extends Error { constructor(message: string, readonly code: RemoteErrorCode) { super(message); } }

const PENDING_LIMIT_MS = 20000;
/** One page load is one session: after a dropped link the same session keeps its place in the call. */
const session = crypto.randomUUID();

export class RemoteConnection {
  state: RemoteState = { phase: 'idle', failures: 0, people: [], engine: { ready: false, video: false, game: false }, rightsChanged: 0 };
  ice: RemoteIceServer[] = [];
  onSignal: (data: SignalData) => void = () => {};
  onIce: (ice: RemoteIceServer[]) => void = () => {};
  /** A new place in the call; an existing media connection of an earlier place is useless. */
  onPlace: () => void = () => {};
  private listeners = new Set<() => void>();
  private socket?: WebSocket; private retry?: ReturnType<typeof setTimeout>; private beat?: ReturnType<typeof setInterval>;
  private attempt = 0; private rev = -1; private heardAt = 0; private place?: string; private sequence = 0;
  private pending = new Map<string, { resolve(): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }>();
  private wants = { muted: true, video: false };
  constructor(private token: string) {}

  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  snapshot = () => this.state;
  private set(patch: Partial<RemoteState>) { this.state = { ...this.state, ...patch }; for (const listener of this.listeners) listener(); }
  private device?: string;
  private get deviceKey() { return `guanlan-remote-device:${this.token.split('.')[0]}`; }

  start() {
    if (!/^[\w-]{8,64}\.[\w-]{20,120}$/.test(this.token)) { this.finish('bad-link', ''); return; }
    if (this.socket || this.state.phase === 'connecting') return;
    clearTimeout(this.retry);
    this.set({ phase: this.state.self ? 'reconnecting' : 'connecting', end: undefined }); this.open();
  }
  private open() {
    const url = new URL('/r/ws', location.href); url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'; url.hash = '';
    const socket = this.socket = new WebSocket(url);
    socket.onopen = () => {
      this.heardAt = Date.now(); clearInterval(this.beat);
      this.write({ type: 'hello', protocol: REMOTE_PROTOCOL, token: this.token, session, device: this.device ?? stored(this.deviceKey) });
      this.beat = setInterval(() => { if (Date.now() - this.heardAt > 25000) socket.close(); else this.write({ type: 'ping', t: Date.now() }); }, 8000);
    };
    socket.onmessage = event => { this.heardAt = Date.now(); this.receive(JSON.parse(event.data as string) as ToRemote); };
    socket.onclose = () => {
      clearInterval(this.beat); if (this.socket !== socket) return; this.socket = undefined;
      for (const [id, entry] of this.pending) { this.pending.delete(id); clearTimeout(entry.timer); entry.reject(new RemoteActionError('连接中断，请核对结果后再试', 'failed')); }
      if (this.state.phase === 'ended') return;
      const waiting = this.state.phase === 'waiting'; this.attempt++;
      this.set({ phase: waiting ? 'waiting' : this.state.self ? 'reconnecting' : 'connecting', failures: this.attempt });
      this.retry = setTimeout(() => this.open(), waiting ? 5000 : Math.min(8000, 700 * 1.7 ** (this.attempt - 1)) * (0.8 + Math.random() * 0.4));
    };
  }
  private receive(message: ToRemote) {
    switch (message.type) {
      case 'welcome': {
        if (message.protocol !== REMOTE_PROTOCOL) { this.finish('version', ''); return; }
        this.attempt = 0; this.ice = message.ice; this.rev = -1;
        // Without storage this page still works until it is closed.
        if (message.device) { this.device = message.device; try { localStorage.setItem(this.deviceKey, message.device); } catch { /* blocked by the browser */ } }
        // Pictures are requested by plain <img> elements, which can only identify themselves with a cookie.
        if (message.assetKey) document.cookie = `guanlan_k=${message.assetKey}; Path=/; SameSite=Strict${location.protocol === 'https:' ? '; Secure' : ''}`;
        const moved = this.place !== message.self.id; this.place = message.self.id;
        this.set({ phase: 'online', self: message.self, end: undefined, failures: 0 });
        this.write({ type: 'mic', muted: this.wants.muted }); this.write({ type: 'video', wanted: this.wants.video });
        this.onIce(this.ice); if (moved) this.onPlace();
        break;
      }
      case 'capabilities': if (this.state.self) this.set({ self: { ...this.state.self, capabilities: message.capabilities, onAir: message.onAir }, rightsChanged: this.state.rightsChanged + 1 }); break;
      case 'ice': this.ice = message.ice; this.onIce(message.ice); break;
      case 'signal': this.onSignal(message.data); break;
      case 'people': this.set({ people: message.people }); break;
      case 'state': this.rev = message.rev; this.set({ view: message.view }); break;
      case 'patch':
        if (message.base !== this.rev || !this.state.view) { if (this.rev !== -1) { this.rev = -1; this.write({ type: 'resync' }); } break; }
        this.rev = message.rev; this.set({ view: applyPatch(this.state.view, message.ops) as RemoteView }); break;
      case 'engine': this.set({ engine: { ready: message.ready, video: message.video, game: message.game } }); break;
      case 'result': {
        const entry = this.pending.get(message.id); if (!entry) break;
        this.pending.delete(message.id); clearTimeout(entry.timer);
        if (message.ok) entry.resolve(); else entry.reject(new RemoteActionError(message.error || '主控端操作失败，请联系主控端核对', message.code ?? 'failed'));
        break;
      }
      case 'bye':
        // The socket closes next; its close handler keeps looking for the main workstation.
        if (message.code === 'stopped') { this.set({ phase: 'waiting', people: [], engine: { ready: false, video: false, game: false } }); this.socket?.close(); break; }
        this.finish(message.code, message.error); break;
    }
  }
  private finish(code: RemoteErrorCode | 'left', error: string) {
    clearTimeout(this.retry); this.set({ phase: 'ended', end: { code, error } }); this.place = undefined;
    const socket = this.socket; this.socket = undefined; clearInterval(this.beat); socket?.close();
  }
  private write(message: FromRemote) { if (this.socket?.readyState === WebSocket.OPEN) { this.socket.send(JSON.stringify(message)); return true; } return false; }
  private request(build: (id: string) => FromRemote): Promise<void> {
    return new Promise((resolve, reject) => {
      const id = `${session.slice(0, 8)}-${++this.sequence}`;
      if (this.state.phase !== 'online' || !this.write(build(id))) { reject(new RemoteActionError('连接中断，恢复后再试', 'failed')); return; }
      this.pending.set(id, { resolve, reject, timer: setTimeout(() => { this.pending.delete(id); reject(new RemoteActionError('主控端没有回应，请核对节目画面', 'failed')); }, PENDING_LIMIT_MS) });
    });
  }
  /** version: the configuration the person was looking at when the edit began. */
  action(action: Record<string, unknown>, version = this.state.view?.state?.production?.configVersion ?? 0) { return this.request(id => ({ type: 'action', id, version, action })); }
  control(command: Record<string, unknown>) { return this.request(id => ({ type: 'control', id, command })); }
  signal(data: SignalData) { this.write({ type: 'signal', data }); }
  mic(muted: boolean) { this.wants.muted = muted; this.write({ type: 'mic', muted }); }
  video(wanted: boolean) { this.wants.video = wanted; this.write({ type: 'video', wanted }); }
  stats(stats: { delayMs?: number; relayed: boolean }) { this.write({ type: 'stats', ...stats }); }
  leave() { this.write({ type: 'leave' }); this.finish('left', ''); }
}
