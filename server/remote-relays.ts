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

export class RemoteRelay {
  readonly status: RemoteRelayStatus;
  private tunnel?: Tunnel;
  private stopped = false;
  private checking?: Promise<void>;
  private credentials = new Map<string, { username: string; credential: string; expires: number }>();
  private dnsError = false;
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
    this.status.detail = this.dnsError ? '媒体中转域名解析失败' : this.entryError ? '网页入口连接失败' :
      this.status.turn === 'unreachable' ? '媒体中转检查失败' : undefined;
    this.change(ice);
  }
  start(handlers: Omit<TunnelHandlers, 'status'>, disconnect: () => void) {
    const entry = this.relay.entry;
    if (entry && !this.tunnel) {
      const status: TunnelHandlers['status'] = state => {
        if (this.stopped) return;
        this.status.entry = state;
        this.entryError = state === 'rejected' || state === 'offline';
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
    const old = this.status.turnAddress;
    try {
      const ip = await this.resolve(turn.host);
      if (!isIPv4(ip)) throw new Error();
      this.status.turnAddress = ip;
      this.dnsError = false;
    } catch { this.dnsError = true; }
    if (this.stopped) return;
    const ip = this.status.turnAddress;
    try {
      if (!ip) throw new Error();
      await this.transport.stunProbe(ip, turn.port);
      this.status.turn = 'reachable';
    } catch { this.status.turn = 'unreachable'; }
    if (this.stopped) return;
    this.status.checkedAt = new Date().toISOString();
    const renew = [...this.credentials.values()].some(c => c.expires - Date.now() < 6 * 3600000);
    this.update(old !== ip || renew);
  }
  forget(label: string) { this.credentials.delete(label); }
  ice(label: string, now = Date.now()): RemoteIceServer[] {
    const turn = this.relay.turn, ip = this.status.turnAddress;
    if (!turn || !ip || this.stopped) return [];
    let auth = this.credentials.get(label);
    if (!auth || auth.expires - now < 6 * 3600000) {
      try {
        const { username, credential } = this.transport.turnCredential(turn.secret, label, 86400, now);
        auth = { username, credential, expires: now + 86400000 };
        this.credentials.set(label, auth);
      } catch { return []; }
    }
    const target = ip + ':' + turn.port;
    const urls = ['turn:' + target + '?transport=udp'];
    if (turn.tcp) urls.push('turn:' + target + '?transport=tcp');
    return [{ urls: ['stun:' + target] }, { urls, username: auth.username, credential: auth.credential }];
  }
}

export function parseRelay(transport: RemoteTransport, code: unknown) {
  try {
    const relay = transport.parseRelayCode(code);
    if (!relay.entry && !relay.turn) throw new Error();
    if (relay.entry) {
      const url = new URL(relay.entry.url);
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new Error();
    }
    return relay;
  } catch { throw new ValidationError('中转机代码无效'); }
}
