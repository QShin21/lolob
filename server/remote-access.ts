import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  defaultRemoteSettings, normalizeRemoteCapabilities, remoteCapabilities, remotePresets,
  REMOTE_MAX_AIR, REMOTE_MAX_LINKS, REMOTE_MAX_ONLINE, type RemoteLink, type RemoteSettings, type RemotePreset,
} from '../shared/remote';
import type { RelayCode } from './remote-transport';
import { writeDurableState } from './durable-state';
import { record, str, ValidationError } from './state';

export const randomToken = (size = 32) => randomBytes(size).toString('base64url');
const hash = (secret: string) => createHash('sha256').update(secret).digest('hex');
const matches = (text: string, digest = '0'.repeat(64)) => timingSafeEqual(Buffer.from(hash(text)), Buffer.from(digest));

export interface StoredLink extends Pick<RemoteLink, 'id'|'name'|'kind'|'preset'|'capabilities'|'slot'|'createdAt'|'boundAt'|'lastSeenAt'> {
  secretHash: string;
  deviceHash?: string;
  muted: boolean;
}
export type Relay = RelayCode & { id: string };
interface AccessData { enabled: boolean; links: StoredLink[]; relays: Relay[]; settings: RemoteSettings }

function name(value: unknown) {
  const text = str(value, 80).trim();
  if (!text || /[\x00-\x1f]/.test(text)) throw new ValidationError('请填写有效的协作名称');
  return text;
}

function capabilities(value: unknown) {
  if (!Array.isArray(value) || !value.every(v => typeof v === 'string' && Object.hasOwn(remoteCapabilities, v))) throw new ValidationError('协作权限无效');
  return normalizeRemoteCapabilities(value);
}

function allocate(links: StoredLink[], link: StoredLink) {
  if (!link.capabilities.includes('air')) { delete link.slot; return; }
  if (link.slot) return;
  for (let i = 1; i <= REMOTE_MAX_AIR; i++) {
    if (!links.some(item => item.slot === i)) { link.slot = i; return; }
  }
  throw new ValidationError('节目声音通道已满，最多 4 位解说');
}

export function patchSettings(current: RemoteSettings, body: unknown): RemoteSettings {
  const patch = record(body);
  for (const [key, value] of Object.entries(patch)) {
    switch (key) {
      case 'programDelayMs': if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 500) continue; break;
      case 'returnSource': if (value === 'program' || value === 'game') continue; break;
      case 'returnQuality': if (value === 'off' || value === '720p' || value === '480p') continue; break;
      case 'monitorDevice': case 'talkbackDevice':
        if (typeof value === 'string' && value.length <= 512 && !/[\x00-\x1f]/.test(value)) continue;
        break;
      case 'monitorGame': case 'gameAudio': if (typeof value === 'boolean') continue; break;
    }
    throw new ValidationError('远端协作设置无效');
  }
  return { ...current, ...patch };
}

class Attempts {
  times: number[] = [];
  until = 0;
  fail(now: number, limit: number) {
    this.times = this.times.filter(t => t > now - 60000);
    if (this.times.length < limit) this.times.push(now);
    if (this.times.length >= limit && now >= this.until) this.until = now + 60000;
  }
}

export class RemoteAccess {
  private data: AccessData = { enabled: false, links: [], relays: [], settings: defaultRemoteSettings() };
  private secrets = new Map<string, string>();
  private ips = new Map<string, Attempts>();
  /** Links whose first device has not yet shown that it received its key. */
  private unconfirmed = new Set<string>();
  private assets = new Map<string, { id: string; until: number }>();
  private file: string;
  constructor(dataDir: string) { this.file = path.join(dataDir, 'remote-access.json'); }

  async load() {
    try {
      const saved: AccessData = JSON.parse(await readFile(this.file, 'utf8'));
      if (!Array.isArray(saved.links) || !Array.isArray(saved.relays) || typeof saved.enabled !== 'boolean') throw new Error();
      this.data = { ...saved, settings: patchSettings(defaultRemoteSettings(), saved.settings) };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw new ValidationError('远端协作配置读取失败');
    }
  }
  get current(): Readonly<AccessData> { return this.data; }
  // The gateway serializes binding and host edits. Only publish a successful durable replacement.
  async save(change: (next: AccessData) => void) {
    const next = structuredClone(this.data);
    change(next);
    try { await writeDurableState(this.file, next); }
    catch { throw new ValidationError('远端协作配置保存失败'); }
    this.data = next;
  }
  link(id: string) {
    const link = this.data.links.find(l => l.id === id);
    if (!link) throw new ValidationError('协作链接不存在');
    return link;
  }
  url(id: string, entry?: string) {
    const secret = this.secrets.get(id);
    return entry && secret ? entry.replace(/\/$/, '') + '/r/#' + id + '.' + secret : undefined;
  }
  async create(body: Record<string, unknown>) {
    if (this.data.links.length >= REMOTE_MAX_LINKS) throw new ValidationError('协作链接数量已满');
    if (typeof body.preset !== 'string' || !Object.hasOwn(remotePresets, body.preset)) throw new ValidationError('协作预设无效');
    const preset = body.preset as RemotePreset, defaults = remotePresets[preset], secret = randomToken();
    const link: StoredLink = {
      id: randomToken(12), name: name(body.name), preset, kind: defaults.kind,
      capabilities: capabilities(body.capabilities === undefined ? defaults.capabilities : body.capabilities),
      muted: false, createdAt: new Date().toISOString(), secretHash: hash(secret),
    };
    allocate(this.data.links, link);
    await this.save(data => data.links.push(link));
    this.secrets.set(link.id, secret);
    return link.id;
  }
  async edit(id: string, body: Record<string, unknown>) {
    const link = { ...this.link(id) };
    if (body.name !== undefined) link.name = name(body.name);
    if (body.capabilities !== undefined) link.capabilities = capabilities(body.capabilities);
    if (body.muted !== undefined) {
      if (typeof body.muted !== 'boolean') throw new ValidationError('静音设置无效');
      link.muted = body.muted;
    }
    allocate(this.data.links, link);
    await this.save(data => { data.links = data.links.map(l => l.id === id ? link : l); });
  }
  async revoke(id: string, renew: boolean) {
    this.link(id);
    const secret = randomToken();
    await this.save(data => {
      if (!renew) data.links = data.links.filter(link => link.id !== id);
      else {
        const link = data.links.find(l => l.id === id)!;
        link.secretHash = hash(secret);
        delete link.deviceHash; delete link.boundAt; delete link.lastSeenAt;
      }
    });
    this.unconfirmed.delete(id);
    if (renew) this.secrets.set(id, secret);
    else this.secrets.delete(id);
    for (const [key, item] of this.assets) if (item.id === id) this.assets.delete(key);
  }

  async login(ip: string, token: string, device: string | undefined, online: ReadonlySet<string>, now = Date.now()) {
    const attempts = this.ips.get(ip) ?? new Attempts();
    const [id, secret, extra] = token.split('.');
    const link = this.data.links.find(l => l.id === id);
    const valid = matches(secret ?? '', link?.secretHash) && extra === undefined;
    const bound = matches(device ?? '', link?.deviceHash), free = !link?.deviceHash || this.unconfirmed.has(id);
    if (!valid || !link || !bound && !free) {
      // The secret cannot be guessed, so the limit only slows down noise and never holds back a valid link.
      if (attempts.until > now) return { code: 'too-many-attempts' } as const;
      attempts.fail(now, 10);
      this.ips.set(ip, attempts);
      if (this.ips.size > 4096) this.ips.delete(this.ips.keys().next().value!);
      return { code: !valid || !link ? 'bad-link' : 'bound-elsewhere' } as const;
    }
    if (online.size >= REMOTE_MAX_ONLINE && !online.has(id)) return { code: 'full' } as const;
    const issued = bound ? undefined : randomToken();
    await this.save(data => {
      const saved = data.links.find(l => l.id === id)!;
      saved.lastSeenAt = new Date(now).toISOString();
      if (issued) { saved.boundAt = saved.lastSeenAt; saved.deviceHash = hash(issued); }
    });
    if (issued) this.unconfirmed.add(id);
    const assetKey = randomToken();
    for (const [key, item] of this.assets) if (item.until <= now) this.assets.delete(key);
    this.assets.set(hash(assetKey), { id, until: Infinity });
    return { id, device: issued, assetKey };
  }
  /** The first message after the welcome proves that the device key arrived. */
  confirm(id: string) { this.unconfirmed.delete(id); }
  disconnect(key: string, now = Date.now()) {
    const item = this.assets.get(hash(key));
    if (item) item.until = now + 60000;
  }
  validAsset(key: string, now = Date.now()) { return (this.assets.get(hash(key))?.until ?? 0) > now; }
  stop() { this.assets.clear(); }
}
