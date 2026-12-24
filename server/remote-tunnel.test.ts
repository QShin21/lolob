import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import dgram from 'node:dgram';
import { EventEmitter, once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { duplexPair } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket, { WebSocketServer } from 'ws';
import { ValidationError } from './state';
import { parseRelayCode, RelayTunnel, stunProbe, turnCredential, type TunnelHandlers, type TunnelResponse, type TunnelSocket } from './remote-tunnel';

const key = randomBytes(32).toString('base64url');
const loopback = '127.0.0.1';
const encode = (obj: unknown) => 'GLR1.' + Buffer.from(JSON.stringify(obj)).toString('base64url');

test('连接码只接受受支持的版本、角色、密钥、端口和入口协议', () => {
  const entry = { url: 'https://ob.example.com', key };
  const turn = { host: 'media.example.com', port: 3478, secret: key, tcp: true };
  const base = { v: 1, name: '测试机' };
  assert.deepEqual(parseRelayCode(encode({ ...base, entry, turn })), { name: base.name, entry, turn });
  for (const url of ['http://127.0.0.1:8790', 'http://[::1]', 'http://localhost']) {
    assert.equal(parseRelayCode(encode({ ...base, entry: { url, key } })).entry?.url, url);
  }
  for (const url of ['http://ob.example.com', 'http://127.0.0.1.example.com', 'https://x@y', 'wss://a', 'https://a/?x', 'https://a/path']) {
    assert.throws(() => parseRelayCode(encode({ ...base, entry: { url, key } })), ValidationError);
  }
  for (const value of [null, '', 'GLR1.a', encode(base), encode({ ...base, entry }) + '=', encode({ ...base, v: 2, turn }),
    encode({ ...base, entry: { ...entry, key: 'x' } }), encode({ ...base, turn: { ...turn, port: 65536 } }),
    encode({ ...base, turn: { ...turn, host: 'user@hostname' } }), encode({ ...base, turn: { ...turn, tcp: 1 } })]) {
    assert.throws(() => parseRelayCode(value), ValidationError);
  }
  assert.deepEqual(turnCredential('secret', 'user', 600, 1700000000000), {
    username: '1700000600:user', credential: 'Agcx/EhjAfaNg7MhzV//om6OmIk=',
  });
});

async function until(condition: () => boolean, detail: string, ms = 3000) {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > ms) assert.fail(detail);
    await delay(10);
  }
}

function frame(kind: number, id: number, payload: unknown) {
  const h = Buffer.alloc(5);
  h[0] = kind;
  h.writeUInt32BE(id, 1);
  return Buffer.concat([h, Buffer.isBuffer(payload) ? payload : Buffer.from(JSON.stringify(payload))]);
}

test('STUN 只接受本次事务的完整响应，超时后释放套接字', async t => {
  let reply = true, closes = 0;
  t.mock.method(dgram, 'createSocket', () => {
    const socket = Object.assign(new EventEmitter(), {
      connect(port: number, host: string, ready: () => void) {
        assert.equal(port, 3478);
        assert.equal(host, loopback);
        ready();
      },
      close() { closes++; },
      send(b: Buffer) {
        assert.equal(b.readUInt16BE(), 1);
        assert.equal(b.readUInt32BE(4), 0x2112a442);
        const response = Buffer.concat([b, Buffer.from('002000080001000000000000', 'hex')]);
        response.writeUInt16BE(0x101);
        response.writeUInt16BE(12, 2);
        response.writeUInt16BE(4242 ^ 0x2112, 26);
        response.writeUInt32BE(0x7f000001 ^ 0x2112a442, 28);
        const fake = Buffer.from(response);
        fake[10] ^= 1;
        socket.emit('message', fake);
        socket.emit('message', response.subarray(0, 24));
        if (reply) socket.emit('message', response);
      },
    });
    return socket;
  });
  assert.deepEqual(await stunProbe(loopback, 3478), { address: loopback, port: 4242 });
  reply = false;
  await assert.rejects(stunProbe(loopback, 3478, 30), /超时/);
  assert.equal(closes, 2);
});

function memoryServer(t: TestContext) {
  const server = http.createServer();
  t.mock.method(net, 'connect', () => {
    const [a, b] = duplexPair();
    for (const end of [a, b]) Object.assign(end, { setTimeout() { return end; }, setNoDelay() { return end; } });
    server.emit('connection', b);
    return a;
  });
  return server;
}

test('密钥被拒后不会按普通断线的短间隔连续重试', async t => {
  const server = memoryServer(t);
  const states: string[] = [];
  server.on('upgrade', (_req, socket) => socket.end('HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n'));
  const tunnel = new RelayTunnel({ url: 'http://127.0.0.1', key }, {
    http() {}, socket() { return null; }, status: state => states.push(state),
  }, { reconnectMs: [5] });
  t.after(() => tunnel.stop());
  tunnel.start();
  await until(() => states.includes('rejected'), '未报告密钥被拒');
  await delay(50);
  assert.deepEqual(states, ['connecting', 'rejected']);
});

test('逐流额度、排队上限、异常帧、断线和停止回调', { timeout: 10000 }, async t => {
  // 不经操作系统的接收缓冲区，精确控制每个 WINDOW 的到达时机。
  const wss = new WebSocketServer({ server: memoryServer(t) });
  let socket: TunnelSocket | undefined, response: TunnelResponse | undefined;
  const calls: number[] = [], states: string[] = [];
  const received: Buffer[] = [];
  const tunnel = new RelayTunnel({ url: 'http://127.0.0.1', key }, {
    http(_req, r) { response = r; },
    socket(_req, accept) {
      socket = accept();
      socket.onClose = code => calls.push(code);
    },
    status: s => states.push(s),
  }, { reconnectMs: [20] });
  t.after(async () => {
    for (const client of wss.clients) client.terminate();
    wss.close();
    await tunnel.stop();
  });
  const connected = once(wss, 'connection');
  tunnel.start();
  const [peer] = await connected as [WebSocket];
  peer.on('message', b => received.push(b as Buffer));
  const open = (kind: 'ws' | 'http', id: number) => peer.send(frame(1, id, { kind, method: 'GET', path: '/', query: '', headers: {}, ip: loopback }));
  open('http', 1);
  open('ws', 2);
  await until(() => !!socket && !!response, '未打开流');
  let done = false;
  const write = response!.write(Buffer.alloc(256 * 1024 + 1)).then(ok => { done = true; return ok; });
  await until(() => received.filter(b => b[0] === 3).length === 8, '没有写满窗口');
  assert.equal(done, false);
  assert.ok(received.filter(b => b[0] === 3).every(b => b.length === 32773));
  peer.send(frame(6, 1, Buffer.from([0, 0, 0, 1])));
  assert.equal(await write, true);
  const pending = response!.write(Buffer.alloc(1));
  const large = 'x'.repeat(1024 * 1024);
  assert.equal(socket!.send(large), 0);
  for (let i = 1; i <= 4; i++) assert.equal(socket!.send(large), i * large.length);
  socket!.send('x');
  assert.deepEqual(calls, [1013]);
  await until(() => received.some(b => b[0] === 5 && b.readUInt32BE(1) === 2), '未关闭超限流');
  assert.equal(JSON.parse(received.find(b => b[0] === 5)!.subarray(5).toString()).code, 1013);
  peer.send(frame(6, 2, Buffer.alloc(0)));
  open('ws', 3);
  peer.send(frame(4, 3, Buffer.from([255])));
  await until(() => calls.length === 2, '异常帧未关闭流');
  assert.deepEqual(calls, [1013, 1002]);
  assert.equal(response!.aborted, false);
  open('ws', 4);
  await until(() => received.some(b => b[0] === 2 && b.readUInt32BE(1) === 4), '后续流被阻塞');
  peer.send(Buffer.from([1, 2, 3]));
  assert.equal(await pending, false);
  assert.equal(response!.aborted, true);
  assert.deepEqual(calls, [1013, 1002, 1006]);
  await until(() => states.filter(s => s === 'online').length === 2, '未自动重连');
  await tunnel.stop();
  const snapshot = [...states];
  await delay(60);
  assert.deepEqual(states, snapshot);
  assert.deepEqual(calls, [1013, 1002, 1006]);
});

async function freePort() {
  const server = net.createServer();
  server.listen(0, loopback);
  await once(server, 'listening');
  const port = (server.address() as net.AddressInfo).port;
  await new Promise<void>(resolve => server.close(() => resolve()));
  return port;
}

test('真实 guanlan-relay 的 HTTP、资源缓存、WebSocket、慢客户端、重连与鉴权', { timeout: 60000 }, async t => {
  if ((spawnSync('go', ['version'], { stdio: 'ignore' }).error as NodeJS.ErrnoException)?.code === 'ENOENT') return t.skip('找不到 go，无法编译真实中转程序');
  const dir = mkdtempSync(join(tmpdir(), 'guanlan-relay-'));
  let stopRelay: (() => Promise<void>) | undefined;
  t.after(async () => {
    try { await stopRelay?.(); }
    finally { rmSync(dir, { recursive: true, force: true }); }
  });
  const bin = join(dir, process.platform === 'win32' ? 'guanlan-relay.exe' : 'guanlan-relay');
  const config = join(dir, '中转.json');
  execFileSync('go', ['build', '-o', bin, '.'], { cwd: 'relay', stdio: 'inherit', env: { ...process.env, CGO_ENABLED: '0' } });
  const code = execFileSync(bin, ['init', '--config', config, '--role', 'both', '--domain', loopback, '--name', '中转测试'], { encoding: 'utf8' });
  const parsed = parseRelayCode(code);
  const cfg = JSON.parse(readFileSync(config, 'utf8'));
  assert.equal(parsed.entry!.key, cfg.entry.hostKey);
  assert.equal(parsed.turn!.secret, cfg.turn.secret);
  const [port, local, turn] = await Promise.all([freePort(), freePort(), freePort()]);
  const url = 'http://' + loopback + ':' + port;
  const localURL = 'http://' + loopback + ':' + local;
  cfg.entry.listen = loopback + ':' + port;
  cfg.entry.trustProxy = [];
  cfg.status.listen = loopback + ':' + local;
  cfg.turn.listen = loopback + ':' + turn;
  writeFileSync(config, JSON.stringify(cfg));
  const child = spawn(bin, ['run', '--config', config], { stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = '';
  child.stdout.on('data', b => logs += b);
  child.stderr.on('data', b => logs += b);
  const states: string[] = [], rejected: string[] = [], closed: number[] = [];
  let hits = 0, sent = 0, slowAborted = false;
  const handlers: TunnelHandlers = {
    status(s) { states.push(s); },
    async http(req, res) {
      if (req.path === '/error') throw new Error('单流异常');
      if (req.path === '/slow') {
        res.head(200, {});
        const chunk = Buffer.alloc(32768);
        for (let i = 0; i < 2048; i++) {
          if (!await res.write(chunk)) { slowAborted = res.aborted; return; }
          sent++;
        }
      } else if (req.path.startsWith('/assets/')) {
        res.head(200, { 'cache-control': 'public, immutable' });
        await res.write(Buffer.from(String(++hits)));
      } else {
        res.head(200, { 'content-type': 'application/json', 'set-cookie': 'lost', Connection: 'x-ignore', 'x-ignore': 'bad' });
        if (req.method !== 'HEAD') await res.write(Buffer.from(JSON.stringify(req)));
      }
      res.end();
    },
    socket(req, accept) {
      if (req.path === '/refuse') return null;
      const s = accept();
      s.onMessage = text => { s.send(text === 'big' ? 'x'.repeat(1024 * 1024) : '应答 ' + text); };
      s.onClose = code => closed.push(code);
    },
  };
  const entry = { url, key: parsed.entry!.key };
  const tunnel = new RelayTunnel(entry, handlers, { reconnectMs: [80] });
  const bad = new RelayTunnel({ ...entry, key }, { ...handlers, status: s => rejected.push(s) });
  stopRelay = async () => {
    await Promise.all([bad.stop(), tunnel.stop()]);
    if (child.exitCode === null && child.signalCode === null) {
      const exit = once(child, 'exit');
      child.kill();
      await exit;
    }
    assert.ok(![entry.key, cfg.turn.secret, code.trim(), 'private-query'].some(s => logs.includes(s)));
  };
  await until(() => logs.includes('本机状态页') || child.exitCode !== null, '中转未启动');
  assert.equal(child.exitCode, null, logs);
  assert.equal((await stunProbe(loopback, turn)).address, loopback);
  const get = (path: string, init?: RequestInit) => fetch(url + path, { signal: AbortSignal.timeout(4000), ...init });
  assert.equal((await get('/r/')).status, 503);
  bad.start();
  await until(() => rejected.includes('rejected'), '错误密钥未被拒绝');
  await bad.stop();
  tunnel.start();
  await until(() => states.includes('online'), '主控端未上线');
  const result = await get('/r/?private-query', { headers: { cookie: 'secret', authorization: 'secret', 'x-forwarded-for': '8.8.8.8' } });
  assert.equal(result.headers.get('set-cookie'), null);
  assert.equal(result.headers.get('x-ignore'), null);
  const request = await result.json();
  assert.equal(request.ip, loopback);
  assert.equal(request.query, 'private-query');
  assert.equal(request.path, '/r/');
  assert.equal(request.headers.cookie, undefined);
  assert.equal(request.headers.authorization, undefined);
  assert.equal(request.headers['x-guanlan-key'], undefined);
  const keyed = async (cookie: string) => (await (await get('/image', { headers: { cookie, 'x-guanlan-key': 'forged-by-visitor' } })).json()).headers;
  const assetKey = 'k'.repeat(32), withKey = await keyed(`other=private; guanlan_k=${assetKey}`);
  assert.equal(withKey['x-guanlan-key'], assetKey);
  assert.equal(withKey.cookie, undefined);
  assert.ok(!JSON.stringify(withKey).includes('private'));
  assert.equal((await keyed('guanlan_k=short'))['x-guanlan-key'], undefined);
  assert.equal((await get('/r/', { method: 'HEAD' })).status, 200);
  assert.equal((await get('/error')).status, 500);
  const asset = async (encoding: string) => (await get('/assets/main.js', { headers: { 'accept-encoding': encoding } })).text();
  assert.equal(await asset('gzip, br'), '1');
  assert.equal(await asset('br'), '1');
  assert.equal(await asset('gzip'), '2');

  const socketURL = url.replace('http:', 'ws:');
  const denied = new WebSocket(socketURL + '/refuse');
  denied.on('error', () => {});
  const [, refusal] = await once(denied, 'unexpected-response');
  assert.equal(refusal.statusCode, 403);
  refusal.destroy();
  denied.terminate();
  const browser = new WebSocket(socketURL + '/socket');
  t.after(() => browser.terminate());
  await once(browser, 'open');
  assert.match(browser.extensions, /permessage-deflate/);
  for (const msg of ['你好', 'big', '继续']) {
    browser.send(msg);
    const [data, binary] = await once(browser, 'message');
    assert.equal(binary, false);
    if (msg === 'big') assert.equal(data.length, 1024 * 1024);
    else assert.equal(data.toString(), '应答 ' + msg);
  }

  const slow = net.connect(port, loopback);
  t.after(() => slow.destroy());
  await once(slow, 'connect');
  slow.pause();
  slow.write('GET /slow HTTP/1.1\r\nHost: localhost\r\n\r\n');
  await until(() => sent >= 8, '未开始大文件传输');
  await delay(200);
  assert.ok(sent < 2048);
  assert.equal((await get('/other')).status, 200);
  slow.destroy();
  await until(() => slowAborted, '浏览器断开未唤醒等待额度的 write');
  const status = await (await fetch(localURL + '/api/status')).json();
  assert.equal(status.remotes, 1);
  assert.ok(!JSON.stringify(status).includes(entry.key));
  assert.equal((await fetch(localURL + '/api/code')).status, 403);

  const other = new WebSocket(socketURL + '/_guanlan/host', 'guanlan-host.1', { headers: { Authorization: 'Bearer ' + entry.key } });
  t.after(() => other.terminate());
  await once(other, 'open');
  await until(() => states.at(-1) === 'taken', '被接管后应停下等待');
  await delay(200);
  assert.equal(states.at(-1), 'taken'); assert.equal(other.readyState, WebSocket.OPEN);
  const taken = once(other, 'close');
  await tunnel.stop(); tunnel.start();
  assert.equal((await taken)[0], 4000);
  await until(() => states.at(-1) === 'online', '重新启动后应接回');
  assert.deepEqual(closed, [1006]);
  assert.equal(await asset('br'), '3');
  await tunnel.stop();
  const snapshot = [...states];
  await delay(120);
  assert.deepEqual(states, snapshot);
  assert.equal((await get('/r/')).status, 503);
});
