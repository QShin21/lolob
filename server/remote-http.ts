import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';
import type { TunnelRequest, TunnelResponse } from './remote-transport';
import type { ResourceCache } from './resource-cache';
import type { StylePackStore } from './style-packs';

export interface RemoteFiles {
  root: string;
  uploadDir: string;
  resources: Pick<ResourceCache, 'read'>;
  champions: () => Promise<unknown>;
  stylePacks: Pick<StylePackStore, 'get'|'asset'>;
}
const artwork = /^\/(?:(?:champion-art|lineup-banners|runes)\/|style-packs\/(?:[\w-][\w.-]*\/)+)[\w-][\w.-]*\.(?:png|webp|jpg|svg)$/;
const headers = {
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin', 'Permissions-Policy': 'microphone=(self), camera=(), geolocation=()',
  'Cache-Control': 'no-store',
};
const csp = "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
const mime: Record<string, string> = {
  '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json',
  '.html': 'text/html', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon',
};
const json = (v: unknown) => ({ bytes: Buffer.from(JSON.stringify(v)), type: 'application/json' });
async function file(root: string, relative: string) {
  const base = await realpath(root), name = await realpath(path.join(base, relative));
  const rel = path.relative(base, name);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || !(await stat(name)).isFile()) throw new Error();
  return { bytes: await readFile(name), type: mime[path.extname(name).toLowerCase()] ?? 'application/octet-stream' };
}
function encoding(header = '') {
  const q = new Map<string, number>();
  for (const token of header.toLowerCase().split(',')) {
    const [name, weight] = token.trim().split(/\s*;\s*q=/);
    q.set(name, Number(weight ?? 1));
  }
  const br = q.get('br') ?? q.get('*') ?? 0, gz = q.get('gzip') ?? q.get('*') ?? 0;
  return br > 0 && br >= gz ? 'br' : gz > 0 ? 'gzip' : '';
}

export class RemoteHttp {
  private cache = new Map<string, Buffer>();
  private size = 0;
  private active = 0;
  constructor(private files: RemoteFiles, private valid: (key: string) => boolean) {}
  private async read({ path: route, query, headers }: TunnelRequest) {
    if (artwork.test(route) || route === '/r/' || route === '/favicon.svg' || /^\/(assets|brand|fonts)\/[\w-][\w.-]*$/.test(route)) {
      return file(path.join(this.files.root, 'dist'), route === '/r/' ? 'remote.html' : route.slice(1));
    }
    const params = new URLSearchParams(query);
    if (!this.valid(headers['x-guanlan-key'] ?? params.get('k') ?? '')) return;
    if (/^\/uploads\/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.(png|jpg|gif|webp)$/.test(route)) return file(this.files.uploadDir, route.slice(9));
    if (route === '/api/resources/asset') return this.files.resources.read(params.get('url'), process.env.RIFTCAST_OFFLINE === '1');
    if (route === '/api/champions') return json(await this.files.champions());
    const pack = /^\/api\/style-packs\/([\w-]+)\/([\w-]+)(?:\/assets\/([\w-]+))?$/.exec(route);
    if (pack) {
      const ref = { id: pack[1], revision: pack[2], name: 'lookup' };
      return pack[3] ? { type: 'image/png', bytes: await this.files.stylePacks.asset(ref, pack[3]) } : json(this.files.stylePacks.get(ref));
    }
  }
  private async compress(bytes: Buffer, key: string, format: string) {
    const cached = this.cache.get(key);
    if (cached) return cached;
    const data = format === 'br' ? await promisify(brotliCompress)(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } }) : await promisify(gzip)(bytes);
    const limit = 48 * 1024 ** 2;
    if (data.length <= limit && !this.cache.has(key)) {
      while (this.size + data.length > limit || this.cache.size >= 4096) {
        const oldest = this.cache.keys().next().value!;
        this.size -= this.cache.get(oldest)!.length;
        this.cache.delete(oldest);
      }
      this.cache.set(key, data); this.size += data.length;
    }
    return data;
  }
  async serve(req: TunnelRequest, res: TunnelResponse) {
    let sent = false;
    const head = (status: number, extra = {}) => { sent = true; res.head(status, { ...headers, ...extra }); };
    this.active++;
    try {
      if (!['GET','HEAD'].includes(req.method) || req.path.length > 512 || req.query.length > 8192) return head(404);
      if (req.path === '/') return head(302, { Location: '/r/' });
      if (this.active > 32) return head(503);
      const resource = await this.read(req);
      if (!resource) return head(404);
      if (res.aborted) return;
      const { type, bytes } = resource;
      const compressible = /javascript|css|html|json|svg/.test(type);
      const format = compressible ? encoding(req.headers['accept-encoding']) : '';
      const tag = '"' + createHash('sha256').update(bytes).digest('base64url') + '-' + format + '"';
      const extra: Record<string,string> = { 'Content-Type': type, ETag: tag };
      if (compressible) extra.Vary = 'Accept-Encoding';
      if (type.includes('html')) extra['Content-Security-Policy'] = csp;
      if (req.path.startsWith('/assets/')) extra['Cache-Control'] = 'public, max-age=31536000, immutable';
      else if (artwork.test(req.path)) extra['Cache-Control'] = 'public, max-age=86400';
      else if (req.path === '/favicon.svg' || /^\/(brand|fonts)\//.test(req.path)) extra['Cache-Control'] = 'max-age=3600';
      if (req.headers['if-none-match']?.split(',').some(v => v.trim().replace(/^W\//,'') === tag || v.trim() === '*')) return head(304, extra);
      if (format) extra['Content-Encoding'] = format;
      const body = format ? await this.compress(bytes, tag, format) : bytes;
      head(200, { ...extra, 'Content-Length': String(body.length) });
      if (req.method === 'GET') for (let i = 0; !res.aborted && i < body.length; i += 32768) {
        if (!await res.write(body.subarray(i, i + 32768))) break;
      }
    } catch { if (!sent && !res.aborted) head(404); }
    finally { this.active--; if (!res.aborted) res.end(); }
  }
}
