import { lookup, resolve4 } from 'node:dns/promises';
import { isIPv4 } from 'node:net';
import type { RemoteIceServer, RemoteRelayStatus } from '../shared/remote';
import type { RemoteTransport, Tunnel, TunnelHandlers } from './remote-transport';
import type { Relay } from './remote-access';
import { ValidationError } from './state';

async function address(host: string) {
  if (isIPv4(host)) return host;
  const ips = await resolve4(host).catch(() => []);
  return ips[0] ?? (await lookup(host, { family: 4 })).address;
}

/** Proxies in fake-ip mode answer every lookup from 198.18.0.0/15, which means nothing outside this computer. */
const placeholder = (ip: string) => /^198\.1[89]\./.test(ip);

export class RemoteRelay {
  readonly status: RemoteRelayStatus;
  private tunnel?: Tunnel;
  private stopped = false;
  private checking?: Promise<void>;
  private credentials = new Map<string, { username: string; credential: string; expires: number }>();
  private dnsError = false;
  /** What everybody is told to connect to: the current address, or the name when only they can look it up. */
  private target?: string;
  private probed?: string;
  private entryError = false;
  constructor(readonly relay: Relay, private transport: RemoteTransport, private change: (ice: boolean) => void,
    private resolve = address) {
    const { id, name, entry, turn } = relay;
    this.status = { id, name, roles: [] };
    if (entry) {
      this.status.roles.push('entry');
      this.status.entryHost = new URL(entry.url).host;
      this.status.entry = 'offline';
    }
    if (turn) {
      this.status.roles.push('turn');
      this.status.turnHost = turn.host;
      this.status.turn = 'unknown';
    }
  }
  private update(ice = false) {
    this.status.detail = this.dnsError ? '媒体中转域名解析失败' :
      this.status.entry === 'taken' ? '另一台主控端正在使用这个入口。要由这台接管，请先停止远端协作再启动' : this.entryError ? '网页入口连接失败' :
      this.status.turn === 'unreachable' ? '媒体中转检查失败' :
      this.target && !this.status.turnAddress ? '这台电脑的代理改写了中转域名，已让各端自行解析域名' : undefined;
    this.change(ice);
  }
  start(handlers: Omit<TunnelHandlers, 'status'>, disconnect: () => void) {
    const entry = this.relay.entry;
    if (entry && !this.tunnel) {
      const status: TunnelHandlers['status'] = state => {
        if (this.stopped) return;
        this.status.entry = state;
        this.entryError = state === 'rejected' || state === 'offline' || state === 'taken';
        if (this.entryError) disconnect();
        this.update();
      };
      try {
        status('connecting');
        this.tunnel = this.transport.createTunnel(entry, { ...handlers, status });
        this.tunnel.start();
      } catch { status('offline'); }
    }
    void this.check();
  }
  async stop() {
    this.stopped = true;
    this.credentials.clear();
    if (this.tunnel) await this.tunnel.stop().catch(() => {});
  }
  check() {
    return this.checking ??= this.probe().finally(() => { this.checking = undefined; });
  }
  private async probe() {
    const turn = this.relay.turn;
    if (!turn) return;
    const old = this.target;
    try {
      const ip = await this.resolve(turn.host);
      if (!isIPv4(ip)) throw new Error();
      const rewritten = ip !== turn.host && placeholder(ip);
      this.probed = ip;
      this.status.turnAddress = rewritten ? undefined : ip;
      this.target = rewritten ? turn.host : ip;
      this.dnsError = false;
    } catch { this.dnsError = true; }
    if (this.stopped) return;
    try {
      if (!this.probed) throw new Error();
      await this.transport.stunProbe(this.probed, turn.port);
      this.status.turn = 'reachable';
      // A proxy that drops UDP says nothing about the relay itself.
    } catch { this.status.turn = this.target && !this.status.turnAddress ? 'unknown' : 'unreachable'; }
    if (this.stopped) return;
    this.status.checkedAt = new Date().toISOString();
    const renew = [...this.credentials.values()].some(c => c.expires - Date.now() < 6 * 3600000);
    this.update(old !== this.target || renew);
  }
  forget(label: string) { this.credentials.delete(label); }
  ice(label: string, now = Date.now()): RemoteIceServer[] {
    const turn = this.relay.turn, host = this.target;
    if (!turn || !host || this.stopped) return [];
    let auth = this.credentials.get(label);
    if (!auth || auth.expires - now < 6 * 3600000) {
      try {
        const { username, credential } = this.transport.turnCredential(turn.secret, label, 86400, now);
        auth = { username, credential, expires: now + 86400000 };
        this.credentials.set(label, auth);
      } catch { return []; }
    }
    const target = host + ':' + turn.port;
    const urls = ['turn:' + target + '?transport=udp'];
    if (turn.tcp) urls.push('turn:' + target + '?transport=tcp');
    return [{ urls: ['stun:' + target] }, { urls, username: auth.username, credential: auth.credential }];
  }
}

export function parseRelay(transport: RemoteTransport, code: unknown) {
  try { return transport.parseRelayCode(code); }
  catch (e) {
    if (e instanceof ValidationError) throw e;
    throw new ValidationError('中转机代码无效');
  }
}
