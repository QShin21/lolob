import { isUtf8 } from 'node:buffer';
import { createHmac, randomBytes } from 'node:crypto';
import dgram from 'node:dgram';
import { isIP } from 'node:net';
import WebSocket from 'ws';
import { ValidationError } from './state';

export interface RelayCode {
  name: string;
  entry?: { url: string; key: string };
  turn?: { host: string; port: number; tcp: boolean; secret: string };
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function validKey(value: unknown): value is string {
  return typeof value === 'string' && value.length === 43 && Buffer.from(value, 'base64url').toString('base64url') === value;
}
function validHost(host: unknown): host is string {
  if (typeof host !== 'string' || host.length > 253 || host.includes('%')) return false;
  if (isIP(host)) return true;
  return !/^[0-9.]+$/.test(host) && host.replace(/\.$/, '').split('.').every(s => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(s));
}
function entryURL(value: unknown): URL {
  const bad = new ValidationError('网页入口须使用 HTTPS 根地址，仅回环地址可使用 HTTP');
  if (typeof value !== 'string' || !/^https?:\/\/[^\s/?#@\\]+\/?$/i.test(value)) throw bad;
  let url: URL;
  try { url = new URL(value); } catch { throw bad; }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const local = host === 'localhost' || host === '::1' || isIP(host) === 4 && host.startsWith('127.');
  if (!validHost(host) || url.port === '0' || url.protocol !== 'https:' && !local) throw bad;
  return url;
}

export function parseRelayCode(text: unknown): RelayCode {
  const bad = new ValidationError('中转连接码格式无效，请复制完整的 GLR1 连接码');
  if (typeof text !== 'string' || text.length > 8192) throw bad;
  const code = text.trim();
  if (!/^GLR1\.[\w-]+$/.test(code)) throw bad;
  const data = Buffer.from(code.slice(5), 'base64url');
  if (!isUtf8(data) || data.toString('base64url') !== code.slice(5)) throw bad;
  let obj: unknown;
  try { obj = JSON.parse(data.toString()); } catch { throw bad; }
  if (!object(obj) || obj.v !== 1 || typeof obj.name !== 'string' || !obj.name.trim() ||
    [...obj.name].length > 128 || /[\p{Cc}]/u.test(obj.name) || !('entry' in obj || 'turn' in obj)) throw bad;
  const result: RelayCode = { name: obj.name };
  if ('entry' in obj) {
    const e = obj.entry;
    if (!object(e) || !validKey(e.key) || typeof e.url !== 'string') throw bad;
    entryURL(e.url);
    result.entry = { url: e.url, key: e.key };
  }
  if ('turn' in obj) {
    const t = obj.turn;
    if (!object(t) || !validHost(t.host) || !validKey(t.secret) || typeof t.tcp !== 'boolean' ||
      typeof t.port !== 'number' || !Number.isInteger(t.port) || t.port < 1 || t.port > 65535) throw bad;
    result.turn = { host: t.host, port: t.port, tcp: t.tcp, secret: t.secret };
  }
  return result;
}

export interface TunnelRequest {
  method: 'GET' | 'HEAD';
  path: string;
  query: string;
  headers: Record<string, string>;
  ip: string;
}
export interface TunnelResponse {
  head(status: number, headers: Record<string, string>): void;
  write(chunk: Buffer): Promise<boolean>;
  end(): void;
  readonly aborted: boolean;
}
export interface TunnelSocket {
  send(text: string): number;
  readonly queued: number;
  close(code?: number, reason?: string): void;
  onMessage: (text: string) => void;
  onClose: (code: number, reason: string) => void;
}
export interface TunnelHandlers {
  http(request: TunnelRequest, response: TunnelResponse): void;
  socket(request: TunnelRequest, accept: () => TunnelSocket): void | null;
  status(state: 'connecting' | 'online' | 'offline' | 'rejected' | 'taken', detail?: string): void;
}

const enum Frame { Open = 1, Head, Data, Text, End, Window }
const initialCredit = 256 * 1024;
const maxQueue = 4 * 1024 * 1024;
const maxText = 1024 * 1024;
const empty = Buffer.alloc(0);
const forwarded = new Set(['accept', 'accept-encoding', 'accept-language', 'user-agent', 'if-none-match',
  'range', 'origin', 'host', 'sec-fetch-site', 'sec-fetch-mode', 'sec-fetch-dest', 'x-guanlan-key']);

function encode(obj: unknown) { return Buffer.from(JSON.stringify(obj)); }
function json(b: Buffer): Record<string, unknown> {
  if (!isUtf8(b)) throw new Error('无效编码');
  const obj: unknown = JSON.parse(b.toString());
  if (!object(obj)) throw new Error('无效的帧内容');
  return obj;
}
function validClose(code: unknown, reason: unknown) {
  return typeof code === 'number' && Number.isInteger(code) && (code >= 1000 && code <= 1003 ||
    code >= 1007 && code <= 1014 || code >= 3000 && code <= 4999) &&
    typeof reason === 'string' && Buffer.byteLength(reason) <= 123;
}
function parseOpen(payload: Buffer) {
  const { kind, method, path, query, headers, ip } = json(payload);
  if (kind !== 'ws' && kind !== 'http' || method !== 'GET' && (method !== 'HEAD' || kind === 'ws') ||
    typeof path !== 'string' || !path.startsWith('/') || /[\s?#\\\p{Cc}]/u.test(path) ||
    typeof query !== 'string' || /[\p{Cc}#]/u.test(query) || typeof ip !== 'string' || !isIP(ip) ||
    !object(headers)) throw new Error('无效请求');
  const request: TunnelRequest = { method, path, query, headers: {}, ip };
  for (const [k, v] of Object.entries(headers)) {
    if (!forwarded.has(k) || typeof v !== 'string' || /[\r\n\0]/.test(v)) throw new Error('无效请求头');
    request.headers[k] = v;
  }
  return { ws: kind === 'ws', request };
}

interface Pending {
  data: Buffer;
  offset: number;
  resolve?: (ok: boolean) => void;
}

class Stream {
  private credit = initialCredit;
  private pending: Pending[] = [];
  private bytes = 0;
  private headed = false;
  private ending?: { code: number; reason: string };
  private closed = false;
  private aborted = false;
  private socket?: TunnelSocket;

  constructor(readonly id: number, private session: Session, private ws: boolean) {}

  private head(status: number, headers: Record<string, string>) {
    if (this.closed) return;
    if (this.headed || !Number.isInteger(status) || status > 599 || status < 200 && !(this.ws && status === 101))
      throw new Error('响应状态无效');
    const data = encode({ status, headers });
    if (data.length > 65536) throw new Error('响应头过长');
    this.headed = true;
    if (!this.session.send(Frame.Head, this.id, data)) this.fail(1013);
  }

  dispatch(handlers: TunnelHandlers, request: TunnelRequest) {
    const self = this;
    if (this.ws) {
      const accept = () => {
        if (this.closed || this.headed) throw new Error('连接已处理');
        this.head(101, {});
        return this.socket = {
          send(text) {
            if (!self.closed && !self.ending) {
              if (typeof text !== 'string' || Buffer.byteLength(text) > maxText) self.fail(1009);
              else self.enqueue(Buffer.from(text));
            }
            return self.bytes;
          },
          get queued() { return self.bytes; },
          close(code = 1000, reason = '') {
            if (!validClose(code, reason)) return self.fail(1002);
            self.end(code, reason);
          },
          onMessage() {},
          onClose() {},
        } as TunnelSocket;
      };
      const result = handlers.socket(request, accept);
      if (!this.headed) {
        this.head(403, {});
        this.finish(1008, '', true);
      }
      Promise.resolve(result).catch(() => this.fail(1011));
      return;
    }
    const response: TunnelResponse = {
      head: (status, headers) => this.head(status, headers),
      write: data => new Promise<boolean>(resolve => {
        if (this.closed || this.ending) return resolve(false);
        if (!this.headed) this.head(200, {});
        this.enqueue(data, resolve);
      }),
      end: () => {
        if (!this.headed) this.head(200, {});
        this.end();
      },
      get aborted() { return self.aborted; },
    };
    Promise.resolve(handlers.http(request, response)).catch(() => this.fail(1011));
  }

  private enqueue(data: Buffer, resolve?: Pending['resolve']) {
    if (this.closed || this.pending.length >= 4096 || data.length + this.bytes > maxQueue ||
        this.session.queued + data.length > 64 * 1024 * 1024) {
      resolve?.(false);
      this.fail(1013);
      return;
    }
    this.pending.push({ data, offset: 0, resolve });
    this.bytes += data.length;
    this.session.queued += data.length;
    this.flush();
  }
  private flush() {
    while (this.pending.length && !this.closed) {
      const item = this.pending[0];
      const left = item.data.length - item.offset;
      const n = this.ws ? left : Math.min(32768, left, this.credit);
      // 大于初始窗口的 TEXT 必须整条发送，随后等待整条消息的额度归还。
      if (left > 0 && !n || this.ws && n > this.credit && this.credit !== initialCredit) return;
      if ((this.ws || n) && !this.session.send(this.ws ? Frame.Text : Frame.Data, this.id, item.data.subarray(item.offset, item.offset + n)))
        return this.fail(1013);
      item.offset += n;
      this.credit -= n;
      this.bytes -= n;
      this.session.queued -= n;
      if (n === left) {
        this.pending.shift();
        item.resolve?.(true);
      }
    }
    if (this.ending && !this.closed) {
      this.session.send(Frame.End, this.id, this.ws ? encode(this.ending) : empty);
      this.finish(this.ending.code, this.ending.reason, false);
    }
  }
  private end(code = 1000, reason = '') {
    if (this.closed || this.ending) return;
    this.ending = { code, reason };
    this.flush();
  }
  receive(kind: Frame, b: Buffer) {
    if (kind === Frame.Window && b.length === 4) {
      const n = b.readUInt32BE();
      if (!n || this.credit + n > initialCredit) return this.fail(1002);
      this.credit += n;
      this.flush();
    } else if (kind === Frame.Text && this.socket && isUtf8(b)) {
      if (!this.ending) Promise.resolve(this.socket.onMessage(b.toString())).catch(() => this.fail(1011));
    } else if (kind === Frame.End) {
      if (this.ws && b.length <= 1024) {
        const { code, reason } = json(b);
        if (validClose(code, reason)) return this.finish(Number(code), String(reason), true);
      } else if (!this.ws && b.length === 0) return this.finish(1000, '', true);
      this.fail(1002);
    } else this.fail(1002);
  }
  fail(code: number) {
    if (this.closed) return;
    if (!this.headed) this.head(500, {});
    if (!this.ws || this.socket) this.session.send(Frame.End, this.id, this.ws ? encode({ code, reason: '' }) : empty);
    this.finish(code, '', true);
  }
  finish(code: number, reason: string, aborted: boolean) {
    if (this.closed) return;
    this.closed = true;
    this.aborted = aborted;
    this.session.streams.delete(this.id);
    this.session.queued -= this.bytes;
    this.bytes = 0;
    for (const item of this.pending) item.resolve?.(false);
    this.pending = [];
    try { Promise.resolve(this.socket?.onClose(code, reason)).catch(() => {}); } catch { /* 用户回调不可中断其他流的关闭 */ }
  }
}

class Session {
  readonly streams = new Map<number, Stream>();
  queued = 0;
  private last = 0;
  constructor(readonly ws: WebSocket, private handlers: TunnelHandlers) {}

  send(kind: Frame, id: number, b: Buffer) {
    if (this.ws.readyState !== WebSocket.OPEN) return false;
    // 留出空间发送 END，让排队超限的流可以单独关闭。
    if (this.ws.bufferedAmount > 17 * 1024 * 1024) {
      this.ws.terminate();
      return false;
    }
    if (kind !== Frame.End && this.ws.bufferedAmount > 16 * 1024 * 1024) return false;
    const frame = Buffer.allocUnsafe(5 + b.length);
    frame[0] = kind;
    frame.writeUInt32BE(id, 1);
    b.copy(frame, 5);
    this.ws.send(frame, { binary: true, compress: kind !== Frame.Data && b.length >= 512 });
    return true;
  }
  receive(raw: WebSocket.RawData, binary: boolean) {
    if (!binary || !Buffer.isBuffer(raw) || raw.length < 5) return this.ws.terminate();
    const kind: Frame = raw[0], id = raw.readUInt32BE(1), b = raw.subarray(5);
    if (!id || ![Frame.Open, Frame.Window, Frame.Text, Frame.End].includes(kind)) return this.ws.terminate();
    if (kind === Frame.Open) {
      if (id <= this.last || this.streams.size >= 512) return this.ws.terminate();
      this.last = id;
      try {
        const { ws, request } = parseOpen(b);
        const stream = new Stream(id, this, ws);
        this.streams.set(id, stream);
        try { stream.dispatch(this.handlers, request); } catch { stream.fail(1011); }
      } catch {
        this.send(Frame.Head, id, encode({ status: 400, headers: {} }));
        this.send(Frame.End, id, empty);
      }
      return;
    }
    if (id > this.last) return this.ws.terminate();
    const stream = this.streams.get(id);
    try { stream?.receive(kind, b); } catch { stream?.fail(1002); }
  }
  disconnect() {
    for (const s of this.streams.values()) s.finish(1006, '', true);
  }
}

export class RelayTunnel {
  private session?: Session;
  private timer?: NodeJS.Timeout;
  private running = false;
  private attempt = 0;
  private readonly url: string;
  constructor(private entry: { url: string; key: string }, private handlers: TunnelHandlers,
    private options?: { reconnectMs?: number[] }) {
    const url = entryURL(entry.url);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.pathname = '/_guanlan/host';
    this.url = url.href;
  }
  start() {
    if (this.running) return;
    this.running = true;
    this.attempt = 0;
    this.connect();
  }
  private status(...args: Parameters<TunnelHandlers['status']>) {
    try { Promise.resolve(this.handlers.status(...args)).catch(() => {}); } catch { /* 状态通知不影响重连 */ }
  }
  private connect() {
    if (!this.running) return;
    this.status('connecting');
    if (!this.running) return;
    const ws = new WebSocket(this.url, 'guanlan-host.1', {
      headers: { Authorization: 'Bearer ' + this.entry.key },
      handshakeTimeout: 10000, maxPayload: 65536 + 5,
      perMessageDeflate: { clientNoContextTakeover: true, serverNoContextTakeover: true, zlibDeflateOptions: { level: 1 } },
    });
    const session = this.session = new Session(ws, this.handlers);
    let rejected = false;
    ws.on('open', () => {
      if (this.session !== session) return;
      this.attempt = 0;
      this.status('online');
    });
    ws.on('message', (raw, binary) => {
      if (this.session === session && ws.readyState === WebSocket.OPEN) session.receive(raw, binary);
    });
    ws.on('unexpected-response', (_req, response) => {
      rejected = response.statusCode === 401;
      response.destroy();
      ws.terminate();
    });
    ws.on('error', () => ws.terminate());
    ws.on('close', code => {
      if (this.session !== session) return;
      this.session = undefined;
      session.disconnect();
      if (!this.running || this.session) return;
      // 两台主控端都自动重连会互相顶替，被接管的一方等操作者重新启动。
      if (code === 4000) { this.status('taken', '另一台主控端正在使用这个网页入口'); return; }
      const delays = this.options?.reconnectMs?.length ? this.options.reconnectMs : [1000, 2000, 5000, 10000, 15000];
      const delay = rejected ? 60000 : delays[Math.min(this.attempt++, delays.length - 1)] * (0.8 + Math.random() * 0.4);
      this.timer = setTimeout(() => this.connect(), delay);
      if (rejected) this.status('rejected', '中转密钥被拒绝，请检查连接码');
      else this.status('offline', '与网页入口的连接已断开');
    });
  }
  async stop(): Promise<void> {
    this.running = false;
    clearTimeout(this.timer);
    const old = this.session;
    this.session = undefined;
    if (!old) return;
    old.disconnect();
    if (old.ws.readyState === WebSocket.CLOSED) return;
    // 先送完已排队的内容（例如“主控端已停止”），再断开。
    await new Promise<void>(resolve => {
      const timer = setTimeout(() => old.ws.terminate(), 1500);
      old.ws.once('close', () => { clearTimeout(timer); resolve(); });
      if (old.ws.readyState === WebSocket.CONNECTING) old.ws.terminate();
      else old.ws.close(1000);
    });
  }
}

export function turnCredential(secret: string, label: string, ttlSeconds: number, now = Date.now()) {
  const username = Math.floor(now / 1000 + ttlSeconds) + ':' + label;
  return { username, credential: createHmac('sha1', secret).update(username).digest('base64') };
}

function mappedAddress(b: Buffer, request: Buffer) {
  if (b.length < 20 || b.readUInt16BE() !== 0x101 || b.readUInt16BE(2) !== b.length - 20 ||
    b.length % 4 || !b.subarray(4, 20).equals(request.subarray(4))) return;
  let mapped: { address: string; port: number } | undefined;
  for (let pos = 20; pos < b.length;) {
    const type = b.readUInt16BE(pos), length = b.readUInt16BE(pos + 2), start = pos + 4;
    pos = start + ((length + 3) & ~3);
    if (pos > b.length) return;
    if (type !== 0x20 && type !== 1) continue;
    if (length !== 8 && length !== 20 || b[start] !== 0 || b[start + 1] !== (length === 8 ? 1 : 2)) return;
    const port = b.readUInt16BE(start + 2) ^ (type === 0x20 ? 0x2112 : 0);
    if (!port) return;
    const ip = Buffer.from(b.subarray(start + 4, start + length));
    if (type === 0x20) for (let i = 0; i < ip.length; i++) ip[i] ^= request[4 + i];
    const address = ip.length === 4 ? [...ip].join('.') : ip.toString('hex').match(/.{4}/g)!.join(':');
    if (!mapped || type === 0x20) mapped = { address, port };
  }
  return mapped;
}

export async function stunProbe(address: string, port: number, timeoutMs = 3000): Promise<{ address: string; port: number }> {
  if (!validHost(address) || !Number.isInteger(port) || port < 1 || port > 65535) throw new ValidationError('中转地址或端口无效');
  const socket = dgram.createSocket(isIP(address) === 6 ? 'udp6' : 'udp4');
  const b = Buffer.alloc(20);
  b.writeUInt16BE(1);
  b.writeUInt32BE(0x2112a442, 4);
  randomBytes(12).copy(b, 8);
  let timer: NodeJS.Timeout | undefined;
  try {
    return await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('媒体中转探测超时')), timeoutMs);
      socket.on('error', () => reject(new Error('媒体中转探测失败')));
      socket.on('message', msg => {
        const result = mappedAddress(msg, b);
        if (result) resolve(result);
      });
      socket.connect(port, address, () => socket.send(b));
    });
  } finally {
    clearTimeout(timer);
    socket.close();
  }
}
