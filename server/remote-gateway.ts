import { access } from 'node:fs/promises';
import path from 'node:path';
import { WebSocket } from 'ws';
import {
  REMOTE_PROTOCOL, type FromRemote, type RemoteEngineReport, type RemoteSnapshot, type ToEngine, type ToRemote, type ToSlot,
} from '../shared/remote';
import type { RemoteTransport, TunnelHandlers } from './remote-transport';
import { randomToken, RemoteAccess, patchSettings, type Relay } from './remote-access';
import { RemoteActions, type ActionHost } from './remote-actions';
import { RemoteHttp, type RemoteFiles } from './remote-http';
import { RemoteRelay, parseRelay } from './remote-relays';
import { RemoteSession } from './remote-session';
import { RemoteStream, type ViewHost } from './remote-stream';
import { engineReport, message, requireValid, signal } from './remote-media';
import type { RemoteAudio } from './remote-obs';
import { record, ValidationError } from './state';

export interface GatewayHost extends ActionHost, RemoteFiles, ViewHost {
  transport: RemoteTransport;
  dataDir: string;
  port: number;
  appVersion: string;
  audio: (config: RemoteAudio, checkDelay?: boolean) => Promise<void>;
  parent?: (message: { type: 'riftcast-remote-engine'; active: boolean; url: string }) => void;
}

function localSend(ws: WebSocket | undefined, msg: ToEngine | ToSlot | { type: 'snapshot'; snapshot: RemoteSnapshot }) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  try {
    if (ws.bufferedAmount > 1024 * 1024) ws.close(1013);
    else ws.send(JSON.stringify(msg));
  } catch { ws.terminate(); }
}

export class RemoteGateway {
  private access: RemoteAccess;
  private stream: RemoteStream;
  private http: RemoteHttp;
  private relays = new Map<string, RemoteRelay>();
  private sessions = new Set<RemoteSession>();
  private online = new Map<string, RemoteSession>();
  private actions = new Map<string, RemoteActions>();
  private activity: RemoteSnapshot['activity'] = [];
  private hosts = new Set<WebSocket>();
  private slots = new Map<number, WebSocket>();
  private engine?: WebSocket;
  private report?: RemoteEngineReport;
  private engineSince = 0;
  private notified = 0;
  private degraded = false;
  private timer?: NodeJS.Timeout;
  private lastCheck = 0;
  private push?: NodeJS.Timeout;
  private lastSnapshot = -Infinity;
  private lastPeople = -Infinity;
  private people = '';
  private ready = '';
  private serial: Promise<unknown> = Promise.resolve();
  private closed = false;
  private audioError = false;
  private loadError = false;
  readonly engineToken = randomToken();
  get engineUrl() { return 'http://127.0.0.1:' + this.host.port + '/remote-engine.html#' + this.engineToken; }
  constructor(private host: GatewayHost) {
    this.access = new RemoteAccess(host.dataDir);
    this.stream = new RemoteStream(host);
    this.http = new RemoteHttp(host, k => this.access.validAsset(k));
  }
  private get running() { return !!this.timer; }
  private get entry() {
    const all = [...this.relays.values()];
    return (all.find(r => r.status.entry === 'online') ?? all.find(r => r.relay.entry))?.relay.entry?.url;
  }
  private queue<T>(work: () => Promise<T>): Promise<T> {
    const task = this.serial.catch(() => {}).then(work);
    this.serial = task;
    return task;
  }
  async initialize() {
    try {
      await this.access.load();
      for (const r of this.access.current.relays) this.relays.set(r.id, this.makeRelay(r));
    } catch {
      this.loadError = true;
      this.relays.clear();
      return;
    }
    const data = this.access.current;
    if (data.enabled) await this.start();
    else {
      // OBS may have acknowledged an offset just before a crash during the first settings save.
      const recovery = await access(path.join(this.host.dataDir, 'remote-obs.json')).then(() => true, () => false);
      if (data.settings.programDelayMs || recovery) await this.syncAudio();
    }
  }
  broadcast() {
    if (this.online.size) this.stream.dirty();
  }
  private changed() {
    if (!this.hosts.size || this.push || this.closed) return;
    const publish = () => {
      this.push = undefined;
      this.lastSnapshot = Date.now();
      const snapshot = this.snapshot();
      for (const ws of this.hosts) localSend(ws, { type: 'snapshot', snapshot });
    };
    const wait = this.lastSnapshot + 250 - Date.now();
    if (wait > 0) this.push = setTimeout(publish, wait);
    else publish();
  }
  private log(name: string, text: string, ok = true) {
    this.activity.unshift({ id: randomToken(12), at: new Date().toISOString(), name, text, ok });
    this.activity.length = Math.min(50, this.activity.length);
    this.changed();
  }
  private get late() { return this.running && !this.engine && Date.now() - this.engineSince >= 10000; }
  snapshot(): RemoteSnapshot {
    const { enabled, settings, links } = this.access.current;
    const relays = [...this.relays.values()].map(r => ({ ...r.status }));
    const detail = this.loadError ? '远端协作配置读取失败' : this.late ? '通话引擎未启动' :
      this.audioError ? '节目声音配置失败，请检查 OBS' : undefined;
    const status = detail ? 'degraded' : !enabled ? 'off' : relays.some(r => r.entry === 'online') ? 'online' :
      relays.some(r => r.entry === 'connecting') ? 'starting' : 'offline';
    return { enabled, status, detail, settings, relays, activity: this.activity.slice(), engine: { connected: !!this.engine, report: this.report },
      links: links.map(({ id, name, kind, preset, capabilities, slot, createdAt, lastSeenAt, boundAt, muted }) => {
        const session = this.online.get(id);
        return { id, name, kind, preset, capabilities, slot, createdAt, lastSeenAt, boundAt, url: this.access.url(id, this.entry),
          online: !!session, blocked: muted, micMuted: session?.micMuted, media: session?.person(this.report?.peers[session.id]).media };
      }),
    };
  }
  private audioConfig(delay = this.access.current.settings.programDelayMs): RemoteAudio {
    return { delay, slots: this.running ? this.access.current.links.flatMap(l => l.slot ? [{
      slot: l.slot, label: l.name, owner: l.id, url: 'http://127.0.0.1:' + this.host.port + '/remote-slot.html?slot=' + l.slot + '#' + this.engineToken,
    }] : []) : [] };
  }
  private async syncAudio() {
    try { await this.host.audio(this.audioConfig()); this.audioError = false; }
    catch { this.audioError = true; }
    this.changed();
  }
  private makeRelay(r: Relay) {
    return new RemoteRelay(r, this.host.transport, ice => {
      if (ice && this.running) this.refreshIce();
      this.changed();
    });
  }
  private startRelay(relay: RemoteRelay) {
    const { id, entry } = relay.relay;
    const valid = () => this.running && this.relays.get(id) === relay;
    const handlers: Omit<TunnelHandlers, 'status'> = {
      http: (req, res) => {
        if (!valid()) return res.end();
        void this.http.serve(req, res).catch(() => {});
      },
      socket: (req, accept) => {
        if (!valid() || !entry || req.method !== 'GET' || req.path !== '/r/ws' || this.sessions.size >= 128 ||
          req.headers.origin !== new URL(entry.url).origin || typeof req.ip !== 'string' || req.ip.length > 128) return null;
        // One address may not hold every place while it has not shown a link.
        if ([...this.sessions].filter(s => !s.link && s.ip === req.ip).length >= 16) return null;
        const session = new RemoteSession(accept(), id, req.ip, (s, m) => this.receive(s, m), (s, reason) => this.leave(s, reason));
        this.sessions.add(session);
      },
    };
    relay.start(handlers, () => this.disconnectRelay(id));
  }
  private disconnectRelay(id: string) {
    for (const s of this.sessions) if (s.relay === id) s.disconnect();
  }
  private ice(id: string) { return [...this.relays.values()].flatMap(r => r.ice(id)); }
  private refreshIce() {
    for (const s of this.online.values()) s.send({ type: 'ice', ice: this.ice(s.id) });
    this.config();
  }
  private config() {
    if (!this.engine) return;
    const peers = [...this.online.values()].map(s => s.config());
    localSend(this.engine, { type: 'config', settings: this.access.current.settings, ice: this.ice('host'), peers,
      slots: this.audioConfig().slots.map(s => s.slot) });
    this.engineState();
  }
  private engineMessage(): Extract<ToRemote, {type:'engine'}> {
    const { gameAudio, returnQuality } = this.access.current.settings;
    return { type: 'engine', ready: !!this.engine, game: gameAudio && this.report?.capture.gameAudio === true,
      video: returnQuality !== 'off' && this.report?.capture.state === 'running' };
  }
  private engineState() {
    const message = this.engineMessage(), key = JSON.stringify(message);
    if (key !== this.ready) {
      this.ready = key;
      for (const s of this.online.values()) s.send(message);
    }
    this.changed();
  }
  private notify(active: boolean) {
    this.notified = Date.now();
    try { this.host.parent?.({ type: 'riftcast-remote-engine', active, url: this.engineUrl }); } catch {}
  }
  private tick() {
    const now = Date.now();
    if (this.late && now - this.notified >= 15000) this.notify(true);
    if (this.degraded !== this.late) { this.degraded = this.late; this.changed(); }
    if (now - this.lastCheck >= 60000) {
      this.lastCheck = now;
      for (const relay of this.relays.values()) void relay.check();
    }
    this.expire(now);
    if (!this.online.size) return;
    const viewers = [...this.online.values()];
    if (now - this.lastPeople >= 200) {
      const people = viewers.map(s => s.person(this.report?.peers[s.id]));
      people.unshift({ id: 'host', name: '主控端', kind: 'director', blocked: false, micMuted: !this.access.current.settings.talkbackDevice,
        onAir: false, media: { ...this.report?.peers.host ?? { state: this.engine ? 'connected' : 'idle' } } });
      for (const person of people) if (person.media.level !== undefined) person.media.level = Math.round(person.media.level * 20) / 20;
      const text = JSON.stringify({ type: 'people', people });
      if (text !== this.people) {
        this.people = text;
        for (const s of viewers) s.sendText(text);
      }
      this.lastPeople = now;
    }
    this.stream.flush(viewers.filter(s => !s.closed), now);
  }
  private async start() {
    if (this.running) return;
    this.engineSince = this.lastCheck = Date.now();
    this.timer = setInterval(() => {
      try { this.tick(); } catch { /* A malformed local sample must not stop the service. */ }
    }, 50);
    this.notify(true);
    for (const relay of this.relays.values()) this.startRelay(relay);
    await this.syncAudio();
  }
  private async stop() {
    if (!this.running) {
      this.engine?.close();
      for (const ws of this.slots.values()) ws.close();
      return;
    }
    clearInterval(this.timer);
    this.timer = undefined;
    this.notify(false);
    for (const s of this.sessions) s.close('stopped');
    for (const s of this.online.values()) this.remove(s, 'stopped');
    this.access.stop();
    this.engine?.close(); this.engine = undefined; this.report = undefined;
    for (const ws of this.slots.values()) ws.close();
    this.slots.clear();
    const tunnels = [...this.relays.values()];
    this.relays.clear();
    for (const r of this.access.current.relays) this.relays.set(r.id, this.makeRelay(r));
    await Promise.all([this.syncAudio(), ...tunnels.map(r => r.stop())]);
  }
  async shutdown() {
    this.closed = true;
    clearTimeout(this.push);
    for (const ws of this.hosts) ws.terminate();
    this.hosts.clear();
    await this.queue(() => this.stop());
  }

  private receive(s: RemoteSession, msg: FromRemote) {
    if (msg.type !== 'hello' && this.online.get(s.link.id) === s) this.access.confirm(s.link.id);
    switch (msg.type) {
      case 'hello':
        void this.queue(async () => {
          if (s.closed || !this.running) return;
          this.expire(Date.now());
          const result = await this.access.login(s.ip, msg.token, msg.device, new Set(this.online.keys()));
          if (result.code) return s.close(result.code);
          if (s.closed) return this.access.disconnect(result.assetKey);
          const previous = this.online.get(result.id);
          const link = s.link = this.access.link(result.id);
          s.assetKey = result.assetKey;
          s.session = msg.session;
          const resume = previous?.session === msg.session;
          if (resume) s.resume(previous);
          else if (previous) this.evict(previous, 'replaced');
          this.online.set(link.id, s);
          if (resume) previous.disconnect();
          const { name, kind, preset, capabilities, slot } = link;
          s.send({ type: 'welcome', protocol: REMOTE_PROTOCOL, assetKey: s.assetKey, appVersion: this.host.appVersion,
            self: { id: s.id, name, kind, preset, capabilities, onAir: !!slot }, device: result.device, ice: this.ice(s.id) });
          s.send(this.engineMessage());
          this.log(name, resume ? '恢复连接' : '加入协作');
          if (!resume) this.config();
          this.people = '';
          this.stream.dirty();
        }).catch(() => s.close('failed'));
        break;
      case 'action': case 'control': {
        const id = s.link.id;
        if (!this.actions.has(id)) this.actions.set(id, new RemoteActions(this.host));
        const current = () => !s.closed && this.online.get(id) === s ? s.link : undefined;
        void this.actions.get(id)!.submit(msg, current, (text, ok) => this.log(s.link.name, text, ok)).then(result => s.send(result));
        break;
      }
      case 'leave': s.close('leave'); break;
      case 'resync': s.rev = undefined; break;
      case 'ping': s.send({ type: 'pong', t: msg.t }); break;
      case 'signal': localSend(this.engine, { type: 'signal', peer: s.id, data: msg.data }); break;
      case 'mic': if (s.mic !== msg.muted) { s.mic = msg.muted; this.config(); } break;
      case 'video': if (s.video !== msg.wanted) { s.video = msg.wanted; this.config(); } break;
      case 'stats': s.delayMs = msg.delayMs; s.relayed = msg.relayed; this.changed(); break;
    }
  }
  private leave(s: RemoteSession, reason?: string) {
    this.sessions.delete(s);
    if (!s.link) { this.log('访客', '登录被拒绝', false); return; }
    this.access.disconnect(s.assetKey);
    if (this.online.get(s.link.id) !== s) return;
    // A lost control socket does not imply that WebRTC media has stopped.
    if (!reason && this.running) {
      s.disconnectedUntil = Date.now() + 45000;
      return;
    }
    this.remove(s, reason);
  }
  private expire(now: number) {
    for (const s of this.online.values()) {
      if (s.disconnectedUntil !== undefined && s.disconnectedUntil <= now) this.remove(s);
    }
  }
  private evict(s: RemoteSession, reason: 'revoked' | 'replaced') {
    if (s.closed) this.remove(s, reason);
    else s.close(reason);
  }
  private remove(s: RemoteSession, reason?: string) {
    this.online.delete(s.link.id);
    for (const relay of this.relays.values()) relay.forget(s.id);
    if (!this.online.size) this.stream.clear();
    this.log(s.link.name, reason === 'replaced' ? '连接已替换' : '离开协作');
    this.config();
  }

  attachHost(ws: WebSocket) {
    this.hosts.add(ws);
    ws.on('error', () => ws.terminate());
    ws.on('close', () => this.hosts.delete(ws));
    localSend(ws, { type: 'snapshot', snapshot: this.snapshot() });
    this.lastSnapshot = Date.now();
  }
  attachLocal(ws: WebSocket, slot?: number) {
    if (slot) {
      this.slots.get(slot)?.close();
      this.slots.set(slot, ws);
      localSend(this.engine, { type: 'slot-ready', slot });
    } else {
      const old = this.engine;
      this.degraded = false;
      this.engine = ws; this.report = undefined;
      old?.close();
      this.config();
      for (const n of this.slots.keys()) localSend(ws, { type: 'slot-ready', slot: n });
    }
    const current = () => (slot ? this.slots.get(slot) : this.engine) === ws;
    ws.on('error', () => ws.terminate());
    ws.on('close', () => {
      if (!current()) return;
      if (slot) this.slots.delete(slot);
      else {
        this.engine = undefined; this.report = undefined;
        this.engineSince = this.notified = Date.now();
        this.engineState();
      }
    });
    ws.on('message', (raw, binary) => {
      if (!current()) return;
      try {
        requireValid(!binary);
        const m = message(raw.toString(), 256 * 1024);
        if (slot) {
          requireValid(m.type === 'signal');
          localSend(this.engine, { type: 'slot-signal', slot, data: signal(m.data) });
        } else if (m.type === 'report') {
          const report = engineReport(m.report, ['host', ...[...this.online.values()].map(s => s.id)], [...this.relays.keys()]);
          const secrets = this.access.current.relays.flatMap(r => [r.entry?.key, r.turn?.secret]).filter(Boolean);
          const text = JSON.stringify(report);
          requireValid(!secrets.some(k => text.includes(k!)));
          this.report = report;
          this.engineState();
        } else if (m.type === 'signal') {
          const data = signal(m.data);
          for (const s of this.online.values()) if (s.id === m.peer) s.send({ type: 'signal', data });
        } else if (m.type === 'slot-signal') {
          requireValid(typeof m.slot === 'number' && Number.isInteger(m.slot) && m.slot >= 1 && m.slot <= 4);
          localSend(this.slots.get(m.slot), { type: 'signal', data: signal(m.data) });
        } else ws.close(1008);
      } catch { ws.close(1008); }
    });
  }

  private async relayEdit(id?: string, code?: unknown) {
    const parsed = id ? undefined : parseRelay(this.host.transport, code);
    const previous = this.access.current.relays.filter(r => id ? r.id === id :
      (parsed?.entry && r.entry && new URL(r.entry.url).host === new URL(parsed.entry.url).host) ||
      (parsed?.turn && r.turn?.host.toLowerCase() === parsed.turn.host.toLowerCase()));
    if (id && !previous.length) throw new ValidationError('中转机不存在');
    const relay = parsed && { ...parsed, id: previous[0]?.id ?? randomToken(12) };
    await this.access.save(data => {
      data.relays = data.relays.filter(r => !previous.some(p => p.id === r.id));
      if (relay) data.relays.splice(previous.length ? this.access.current.relays.indexOf(previous[0]) : data.relays.length, 0, relay);
    });
    for (const r of previous) {
      const old = this.relays.get(r.id);
      this.relays.delete(r.id);
      this.disconnectRelay(r.id);
      await old?.stop();
    }
    if (relay) {
      const next = this.makeRelay(relay);
      this.relays.set(relay.id, next);
      this.relays = new Map(this.access.current.relays.map(r => [r.id, this.relays.get(r.id)!]));
      if (this.running) this.startRelay(next);
    }
    if (this.running) this.refreshIce();
  }
  private async linkEdit(id: string, operation: string, body: Record<string, unknown>) {
    const old = this.access.link(id);
    if (operation === 'renew' || operation === 'delete') {
      await this.access.revoke(id, operation === 'renew');
      const session = this.online.get(id);
      if (session) this.evict(session, 'revoked');
      this.actions.delete(id);
    } else {
      if (operation === 'mute' && typeof body.muted !== 'boolean') throw new ValidationError('静音设置无效');
      await this.access.edit(id, operation === 'mute' ? { muted: body.muted } : { name: body.name, capabilities: body.capabilities });
      const session = this.online.get(id);
      if (session) {
        const link = session.link = this.access.link(id);
        if (operation !== 'mute') session.send({ type: 'capabilities', capabilities: link.capabilities, onAir: !!link.slot });
        this.stream.dirty();
      }
    }
    this.config();
    const latest = this.access.current.links.find(l => l.id === id);
    if (this.running && (old.slot !== latest?.slot || old.slot && old.name !== latest?.name)) await this.syncAudio();
  }
  async update(method: string, route: string, value: unknown) {
    if (this.closed || this.loadError) throw new ValidationError('远端协作当前不可用');
    const check = /^\/relays\/([\w-]+)\/check$/.exec(route);
    if (method === 'POST' && check) {
      const relay = this.relays.get(check[1]);
      if (!relay) throw new ValidationError('中转机不存在');
      await relay.check();
      if (this.relays.get(check[1]) === relay) localSend(this.engine, { type: 'test-relay', relay: check[1], ice: relay.ice('host') });
      return this.snapshot();
    }
    return this.queue(async () => {
      const body = record(value ?? {});
      const match = /^\/links\/([\w-]+)(?:\/(renew|mute))?$/.exec(route);
      let copy: string | undefined;
      if (method === 'POST' && route === '/start') {
        if (!this.entry) throw new ValidationError('请先添加带网页入口的中转机');
        if (!this.running) { await this.access.save(data => { data.enabled = true; }); await this.start(); }
      } else if (method === 'POST' && route === '/stop') {
        if (this.access.current.enabled) await this.access.save(data => { data.enabled = false; });
        await this.stop();
      } else if (method === 'POST' && route === '/relays') await this.relayEdit(undefined, body.code);
      else if (method === 'DELETE' && /^\/relays\/[\w-]+$/.test(route)) await this.relayEdit(route.slice(8));
      else if (method === 'POST' && route === '/links') {
        if (!this.entry) throw new ValidationError('请先添加带网页入口的中转机');
        copy = await this.access.create(body);
        if (this.running && this.access.link(copy).slot) { this.config(); await this.syncAudio(); }
      } else if (match && (match[2] ? method === 'POST' : ['PATCH','DELETE'].includes(method))) {
        if (match[2] === 'renew' && !this.entry) throw new ValidationError('请先添加带网页入口的中转机');
        await this.linkEdit(match[1], match[2] ?? method.toLowerCase(), body);
        if (match[2] === 'renew') copy = match[1];
      } else if (method === 'PATCH' && route === '/settings') {
        const old = this.access.current.settings;
        const settings = patchSettings(old, value);
        const changed = old.programDelayMs !== settings.programDelayMs;
        if (changed) await this.host.audio(this.audioConfig(settings.programDelayMs), true);
        try { await this.access.save(data => { data.settings = settings; }); }
        catch (e) { if (changed) await this.syncAudio(); throw e; }
        this.config();
      } else throw new ValidationError('协作操作无效');
      this.changed();
      return { ...this.snapshot(), ...(copy ? { url: this.access.url(copy, this.entry) } : {}) };
    });
  }
}
