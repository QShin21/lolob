// End to end check of remote collaboration: the real relay program, the real service and real WebRTC in Chromium.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { WebSocket } from 'ws';
import { browserExecutable } from './browser-executable.mjs';
import { isolatedNativeEnvironment } from './verify-native-safety.mjs';

const { chromium } = await import(process.env.RIFTCAST_PLAYWRIGHT_MODULE ? pathToFileURL(process.env.RIFTCAST_PLAYWRIGHT_MODULE).href : 'playwright');
const version = JSON.parse(await readFile('package.json', 'utf8')).version;
const evidence = path.resolve(`verification-output/release-${version}/remote-collaboration`); await mkdir(evidence, { recursive: true });
const sandbox = await mkdtemp(path.join(os.tmpdir(), 'guanlan-remote-')), dataDir = path.join(sandbox, 'data'); await mkdir(dataDir);
const checks = [], errors = [], children = [], pages = {};
const freePort = async () => { const server = createServer(); await new Promise(done => server.listen(0, '127.0.0.1', done)); const { port } = server.address(); await new Promise(done => server.close(done)); return port; };
const [port, entryPort, statusPort, turnPort] = [await freePort(), await freePort(), await freePort(), await freePort()];
const host = `http://127.0.0.1:${port}`, entry = `http://127.0.0.1:${entryPort}`;
const check = name => { checks.push(name); console.log('✓', name); };
async function until(work, label, ms = 15000) {
  const end = Date.now() + ms; let last;
  while (Date.now() < end) { try { const value = await work(); if (value) return value; } catch (error) { last = error; } await new Promise(done => setTimeout(done, 100)); }
  throw new Error(`等待超时：${label}${last ? `（${last.message}）` : ''}`);
}
let log = '';
function run(command, args, options = {}) { const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe', 'ipc'], ...options }); child.stdout.on('data', data => log += data); child.stderr.on('data', data => log += data); children.push(child); return child; }

const relayBinary = process.env.GUANLAN_RELAY_BIN || path.join(sandbox, process.platform === 'win32' ? 'relay.exe' : 'relay');
if (!process.env.GUANLAN_RELAY_BIN) execFileSync('go', ['build', '-buildvcs=false', '-o', relayBinary, '.'], { cwd: 'relay', stdio: 'inherit', env: { ...process.env, CGO_ENABLED: '0' } });
// The media relay needs an address that other network interfaces can reach; tunnel and carrier ranges are skipped.
const lan = Object.values(os.networkInterfaces()).flat().find(item => item.family === 'IPv4' && !item.internal && !/^(198\.1[89]\.|100\.|169\.254\.)/.test(item.address))?.address ?? '127.0.0.1';
const relayConfig = path.join(sandbox, 'relay.json');
execFileSync(relayBinary, ['init', '--config', relayConfig, '--role', 'both', '--domain', lan, '--name', '测试中转']);
const config = JSON.parse(await readFile(relayConfig, 'utf8'));
Object.assign(config.entry, { listen: `127.0.0.1:${entryPort}`, publicUrl: entry });
Object.assign(config.turn, { listen: `:${turnPort}`, minPort: 42000, maxPort: 42099, allowPrivatePeers: true });
config.status.listen = `127.0.0.1:${statusPort}`; await writeFile(relayConfig, JSON.stringify(config));
const relayCode = execFileSync(relayBinary, ['code', '--config', relayConfig], { encoding: 'utf8' }).trim();
const startRelay = async () => { const child = run(relayBinary, ['run', '--config', relayConfig], { stdio: ['ignore', 'pipe', 'pipe'] }); await until(async () => (await fetch(entry + '/healthz')).ok, '中转启动'); return child; };

let browser;
/** Keeps every peer connection reachable, and can forbid direct routes. */
function instrument(relayOnly) {
  const Native = RTCPeerConnection; window.peerConnections = [];
  window.RTCPeerConnection = class extends Native { constructor(options) { super({ ...options, ...(relayOnly ? { iceTransportPolicy: 'relay' } : {}) }); window.peerConnections.push(this); } };
}
/** Stands in for the programme window of the desktop app: a sample frame, a moving mark and a tone as game sound. */
function programme(picture) {
  window.riftcastEngine = { prepareCapture: async () => ({ ok: true }), releaseCapture: async () => {} };
  navigator.mediaDevices.getDisplayMedia = async () => {
    const canvas = document.createElement('canvas'); canvas.width = 1920; canvas.height = 1080;
    const context = canvas.getContext('2d'), image = new Image(); image.src = picture; await image.decode();
    setInterval(() => { context.drawImage(image, 0, 0, 1920, 1080); context.fillStyle = '#fff'; context.fillRect(Date.now() / 10 % 1920, 1076, 60, 4); }, 33);
    const audio = new AudioContext(), tone = audio.createOscillator(), level = audio.createGain(), out = audio.createMediaStreamDestination();
    level.gain.value = 0.2; tone.connect(level).connect(out); tone.start();
    return new MediaStream([...canvas.captureStream(30).getVideoTracks(), ...out.stream.getAudioTracks()]);
  };
}
async function open(name, url, { relayOnly = false, picture } = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['microphone', 'clipboard-read', 'clipboard-write'], locale: 'zh-CN' });
  await context.addInitScript(instrument, relayOnly);
  if (picture) await context.addInitScript(programme, picture);
  const page = pages[name] = await context.newPage(); page.setDefaultTimeout(8000);
  page.on('pageerror', error => errors.push(`${name}: ${error.message}`));
  await page.goto(url); return page;
}
/** Sound energy received on one line of the newest connection during the given time. */
const energy = (page, mid, ms = 2500) => page.evaluate(async ({ mid, ms }) => {
  const read = async () => { let total = 0; for (const item of (await window.peerConnections.at(-1).getStats()).values()) if (item.type === 'inbound-rtp' && item.kind === 'audio' && (mid === null || item.mid === mid)) total += item.totalAudioEnergy ?? 0; return total; };
  const before = await read(); await new Promise(done => setTimeout(done, ms)); return await read() - before;
}, { mid, ms });
const snapshot = async () => (await fetch(host + '/api/remote')).json();
const person = async name => (await snapshot()).links.find(link => link.name === name);
const connected = name => until(async () => (await person(name)).media?.state === 'connected', `${name} 接通`);
async function join(name, url, options) {
  const page = await open(name, url, options); await page.getByLabel(/我已戴好耳机/).check();
  await page.getByRole('button', { name: '加入', exact: true }).click(); await connected(name); return page;
}
/** A visitor that speaks the protocol directly, to try what the pages would never offer. */
async function rawVisitor(url) {
  const socket = new WebSocket(entry.replace('http', 'ws') + '/r/ws', { headers: { Origin: entry } }), received = [];
  socket.on('message', data => received.push(JSON.parse(data))); await once(socket, 'open');
  const wait = (type, label = type) => until(() => received.find(message => message.type === type), label);
  socket.send(JSON.stringify({ type: 'hello', protocol: (await import('tsx/esm/api').then(({ tsImport }) => tsImport('../shared/remote.ts', import.meta.url))).REMOTE_PROTOCOL, token: new URL(url).hash.slice(1), session: 'raw-visitor-1' }));
  let sequence = 0;
  return { socket, received, wait, async act(body) { const id = `raw-${++sequence}`; socket.send(JSON.stringify({ id, ...body })); return until(() => received.find(message => message.type === 'result' && message.id === id), 'result'); } };
}

try {
  let relay = await startRelay();
  const service = run(process.execPath, ['--import', 'tsx', 'server/index.ts'], { env: { ...await isolatedNativeEnvironment(sandbox), PORT: String(port), RIFTCAST_DATA_DIR: dataDir, RIFTCAST_OBS_AUTOSTART: '0', RIFTCAST_AUTO_CONNECT: '0', RIFTCAST_OFFLINE: '1' } });
  await until(async () => (await fetch(host + '/api/health')).ok, '服务启动', 30000);
  browser = await chromium.launch({ ...browserExecutable(), args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--disable-features=WebRtcHideLocalIpsWithMdns'] });

  // The workstation: add the relay, start, hand out links.
  const desk = await open('主控端', host + '/#settings'); await desk.locator('.settings-directory-more').click(); await desk.locator('#settings-nav-remote').click();
  const pane = desk.locator('.remote-host');
  await pane.getByLabel('连接码').fill(relayCode); await pane.getByRole('button', { name: '添加', exact: true }).click();
  await pane.getByRole('button', { name: '启动远端协作' }).click(); await pane.getByText('入口已连接').waitFor(); await pane.getByText('中转可到达').waitFor();
  const links = {};
  for (const [name, preset] of [['解说甲', 'commentator'], ['解说乙', 'commentator'], ['副导播', 'director'], ['字幕员', 'subtitle']]) {
    await pane.getByLabel('名字').fill(name); await pane.getByLabel('席位').selectOption(preset); await pane.getByRole('button', { name: '生成链接' }).click();
    links[name] = await until(async () => (await person(name))?.url, `${name} 的链接`);
    // The page clears the form when its own response arrives, which can trail the server state by a moment.
    await until(async () => await pane.getByLabel('名字').inputValue() === '', `${name} 的表单清空`);
  }
  assert.ok(Object.values(links).every(url => url.startsWith(entry + '/r/#')) && new Set(Object.values(links)).size === 4);
  check('主控端添加中转、启动并生成一人一条的链接');

  const { token } = await (await fetch(host + '/api/remote/engine')).json();
  const picture = `data:image/png;base64,${(await readFile('docs/user-manual-2.1.0/images/scene-live.png')).toString('base64')}`;
  await open('引擎', `${host}/remote-engine.html#${token}`, { picture }); const slots = [];
  for (const slot of [1, 2]) slots.push(await open(`声音来源 ${slot}`, `${host}/remote-slot.html?slot=${slot}#${token}`));
  const before = await (await fetch(host + '/api/state')).json();
  const first = await join('解说甲', links.解说甲), second = await join('解说乙', links.解说乙, { relayOnly: true }), director = await join('副导播', links.副导播);
  check('解说与导播用浏览器打开链接即可加入');
  await until(async () => (await person('解说乙')).media.path === 'relay', '解说乙走中转'); assert.equal((await person('解说甲')).media.path, 'direct');
  check('可以直连的直连，无法直连的经中转接通');

  for (const page of [first, second, director]) {
    const seen = () => page.evaluate(() => { const video = document.querySelector('video'); return video && [video.videoWidth, video.currentTime]; });
    const [width, time] = await until(async () => { const value = await seen(); return value?.[0] >= 640 && value; }, '返送画面'); assert.ok(width <= 1280);
    await until(async () => (await seen())[1] > time + 0.5, '返送画面持续更新');
  }
  assert.ok((await energy(first, '1', 1200)) > 1e-4, '返送比赛声音'); check('返送画面和比赛声音经直连与中转都能到达');

  // Everybody joins silent; only an opened microphone reaches the programme.
  assert.ok((await energy(slots[0], null, 1200)) < 1e-6, '加入后默认静音');
  await first.keyboard.press('Space'); await first.getByText('正在播出 · 进节目').waitFor();
  const [toSlot, toOther, toSelf, toWrongSlot, toDirector] = await Promise.all([energy(slots[0], null), energy(second, '0'), energy(first, '0'), energy(slots[1], null), energy(director, '0')]);
  assert.ok(toSlot > 0.01 && toOther > 0.01 && toDirector > 0.01, `声音应当到达节目和其他人：${[toSlot, toOther, toDirector]}`);
  assert.ok(toSelf < 1e-4, `解说听到了自己：${toSelf}`); assert.ok(toWrongSlot < 1e-6, `声音进了别人的通道：${toWrongSlot}`);
  check('解说之间与导播能互相听到，本人听不到自己，声音只进自己的节目通道');
  await pane.locator('.remote-person', { hasText: '解说甲' }).getByRole('button', { name: '禁麦', exact: true }).click(); await first.getByText('主控端已将你禁麦').waitFor();
  // Sound already on its way fades out within a second; after that the line must stay silent.
  await new Promise(done => setTimeout(done, 1200));
  assert.ok((await energy(slots[0], null, 1500)) < 1e-6, '禁麦后仍有声音');
  await pane.locator('.remote-person', { hasText: '解说甲' }).getByRole('button', { name: '解除禁麦' }).click(); await first.getByText('正在播出 · 进节目').waitFor();
  check('主控端可以单独禁麦和解除');

  // Captures for the user manual, taken with everybody in the call.
  await second.keyboard.press('Space'); await second.getByText('正在播出 · 进节目').waitFor(); await new Promise(done => setTimeout(done, 1200));
  await desk.bringToFront(); await desk.setViewportSize({ width: 1440, height: 1080 }); await pane.evaluate(element => { for (let node = element; node; node = node.parentElement) node.scrollTop = 0; });
  await director.evaluate(() => document.querySelector('.remote-desk > main')?.scrollTo(0, 0));
  await until(async () => (await person('解说甲')).media.level > 0.2 && (await person('解说乙')).media.level > 0.2, '两位解说都在说话');
  // The manual is public: show a documentation address in place of this computer's own.
  await desk.evaluate(address => { const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); while (walk.nextNode()) if (walk.currentNode.data.includes(address)) walk.currentNode.data = walk.currentNode.data.replace(address, '203.0.113.8'); }, lan);
  for (const [name, page] of [['remote-host', desk], ['remote-commentator', first], ['remote-director', director]]) await page.screenshot({ path: path.join(evidence, `${name}.png`) });
  await second.keyboard.press('Space');

  // Direction, with rights taken back while the page is open.
  await director.getByRole('button', { name: '选手数据榜' }).click(); await until(async () => (await (await fetch(host + '/api/state')).json()).previewScene === 'ranking', '远端选择待播');
  await fetch(`${host}/api/remote/links/${(await person('副导播')).id}`, { method: 'PATCH', headers: { 'content-type': 'application/json', 'x-seat-token': await desk.evaluate(() => sessionStorage.getItem('riftcast-seat-token')) }, body: JSON.stringify({ capabilities: ['voice', 'preview'] }) }).then(async response => assert.equal(response.status, 200, await response.text()));
  await until(async () => await director.getByRole('button', { name: '切入节目' }).count() === 0, '收回切换权限');
  check('导播端按权限操作，收回立即生效');
  const raw = await rawVisitor(links.字幕员); await raw.wait('welcome'); const { state } = (await raw.wait('state')).view;
  for (const [body, expected] of [
    [{ type: 'action', version: state.production.configVersion, action: { type: 'take' } }, 'forbidden'],
    [{ type: 'action', version: state.production.configVersion, action: { type: 'set-settings', patch: { obsUrl: 'ws://attacker' } } }, 'forbidden'],
    [{ type: 'action', version: state.production.configVersion, action: { type: 'set-overlay', patch: { tickerText: '越权', nativeHud: true } } }, 'forbidden'],
    [{ type: 'control', command: { action: 'start-stream' } }, 'forbidden'],
    [{ type: 'control', command: { action: 'audio', name: 'RiftCast 桌面音频', muted: true } }, 'forbidden'],
  ]) { const result = await raw.act(body); assert.equal(result.ok, false); assert.equal(result.code, expected, JSON.stringify(body)); }
  const text = JSON.stringify(raw.received), secrets = [config.entry.hostKey, config.turn.secret, token, dataDir, ...Object.entries(links).filter(([name]) => name !== '字幕员').map(([, url]) => url.split('.').at(-1))];
  for (const secret of secrets) assert.ok(!text.includes(secret), '向远端泄露了主控端信息');
  assert.equal((await raw.act({ type: 'action', version: raw.received.filter(message => message.type === 'state').at(-1).view.state.production.configVersion, action: { type: 'set-overlay', patch: { tickerText: '远端字幕' } } })).ok, true);
  assert.equal((await (await fetch(host + '/api/state')).json()).overlay.tickerText, '远端字幕'); raw.socket.send(JSON.stringify({ type: 'leave' })); raw.socket.close();
  check('越权请求由服务端拒绝，远端收到的内容不含密钥和路径');
  for (const target of ['/api/state', '/api/remote', '/api/remote/engine', '/remote-engine.html', '/index.html', '/r/..%2f..%2fpackage.json', '/uploads/../package.json']) assert.notEqual((await fetch(entry + target)).status, 200, target);
  assert.equal((await fetch(entry + '/api/action', { method: 'POST', body: '{}' })).status, 405);
  check('入口不能访问主控端自己的页面和接口');

  const stranger = await open('陌生设备', links.解说甲); await stranger.getByText('这条链接已在另一台设备上使用').waitFor(); check('链接绑定首次打开它的设备');

  // Losing the entry must not touch the running call.
  relay.kill(); await once(relay, 'exit'); await first.getByText('连接中断，正在重连').waitFor();
  assert.ok((await energy(slots[0], null, 1500)) > 0.005, '入口断开后直连的声音应当继续');
  relay = await startRelay(); await first.getByText('连接中断，正在重连').waitFor({ state: 'detached', timeout: 25000 }); await connected('解说甲');
  await until(async () => (await person('解说乙')).media?.state === 'connected', '中转恢复后解说乙自动接回', 40000);
  assert.ok((await energy(slots[0], null, 1500)) > 0.005); check('入口中断时直连的通话继续，恢复后自动重连');

  await second.getByRole('button', { name: '离开' }).click(); await second.locator('dialog').getByRole('button', { name: '离开', exact: true }).click(); await until(async () => !(await person('解说乙')).online, '主动离开');
  await pane.locator('.remote-person', { hasText: '解说甲' }).getByRole('button', { name: '更多' }).click(); await desk.getByRole('button', { name: '删除', exact: true }).click(); await desk.getByRole('button', { name: '确认删除' }).click();
  await first.getByText('链接已失效').waitFor(); await until(async () => (await energy(slots[0], null, 400)) < 1e-6, '作废后不再有声音'); check('链接可以单独作废，立即断开');
  await pane.getByRole('button', { name: '停止', exact: true }).click(); await desk.getByRole('button', { name: '停止并断开' }).click(); await director.getByText('主控端已停止远端协作').waitFor();
  await pane.getByRole('button', { name: '启动远端协作' }).click(); await director.getByText('主控端已停止远端协作').waitFor({ state: 'detached', timeout: 15000 }); await connected('副导播'); check('停止后远端等待，重新启动后自动回来');
  const after = await (await fetch(host + '/api/state')).json(); assert.equal(after.programScene, before.programScene); assert.deepEqual(after.production.program?.key, before.production.program?.key); check('整个过程没有改动正在播出的节目');
  assert.deepEqual(errors, []); service.kill();
  await writeFile(path.join(evidence, 'report.json'), JSON.stringify({ status: 'passed', version, checks, errors }, null, 2));
  console.log(`远端协作验证通过，共 ${checks.length} 项`);
} catch (error) {
  console.error(error); process.exitCode = 1;
  for (const [name, page] of Object.entries(pages)) await page.screenshot({ path: path.join(evidence, `failure-${name}.png`) }).catch(() => {});
  await writeFile(path.join(evidence, 'report.json'), JSON.stringify({ status: 'failed', version, checks, errors: [...errors, error.message], log: log.slice(-4000) }, null, 2));
} finally {
  await browser?.close(); for (const child of children) child.kill();
  await new Promise(done => setTimeout(done, 300)); await rm(sandbox, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
}
process.exit();
