// Changes-only state messages and resting pages: the same picture, the same input, less work.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { browserExecutable } from './browser-executable.mjs';
import { isolatedNativeEnvironment } from './verify-native-safety.mjs';
import { reportFixture } from './report-093-fixture.mjs';
const { chromium } = await import(process.env.RIFTCAST_PLAYWRIGHT_MODULE ? pathToFileURL(process.env.RIFTCAST_PLAYWRIGHT_MODULE).href : 'playwright');

const checks = [], check = name => { checks.push(name); console.log('✓', name); }, wait = ms => new Promise(done => setTimeout(done, ms));
async function service(delta) {
  const sandbox = await mkdtemp(path.join(os.tmpdir(), 'guanlan-delta-')), data = path.join(sandbox, 'data'); await mkdir(data);
  const state = reportFixture(); state.programScene = 'standby'; state.previewScene = 'standby'; await writeFile(path.join(data, 'state.json'), JSON.stringify(state));
  const free = createServer(); await new Promise(done => free.listen(0, '127.0.0.1', done)); const { port } = free.address(); await new Promise(done => free.close(done));
  const child = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], { env: { ...await isolatedNativeEnvironment(sandbox), PATH: process.env.PATH, PORT: String(port), RIFTCAST_DATA_DIR: data, RIFTCAST_OBS_AUTOSTART: '0', NODE_ENV: 'production', RIFTCAST_STATE_DELTA: delta ? '1' : '0' }, stdio: 'ignore' });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* starting */ } await wait(200); }
  let token = '';
  const post = async (route, body) => { const response = await fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Seat-Token': token }, body: JSON.stringify(body) }); const value = await response.json(); assert.ok(response.ok, JSON.stringify(value)); return value; };
  token = (await post('/api/control/seat', { name: '主机导播', role: 'director', fresh: true })).token;
  return { base, post, act: async action => { const { production } = await (await fetch(`${base}/api/state`)).json(); return post('/api/action', { ...action, expectedConfigVersion: production.configVersion, requestId: crypto.randomUUID() }); }, close: async () => { child.kill('SIGTERM'); await Promise.race([new Promise(done => child.once('exit', done)), wait(4000)]); child.kill('SIGKILL'); await rm(sandbox, { recursive: true, force: true }); } };
}
const services = [], browser = await chromium.launch({ ...browserExecutable() });
try {
  services.push(await service(true), await service(false)); const shots = [];
  for (const [index, current] of services.entries()) {
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } }), frames = []; page.on('websocket', socket => { if (/\/ws(\?|$)/.test(socket.url())) socket.on('framereceived', frame => frames.push(String(frame.payload))); });
    await page.goto(`${current.base}/overlay?preview=1`, { waitUntil: 'load' }); await wait(800);
    await current.act({ type: 'preview-scene', scene: 'standby' });
    await current.act({ type: 'set-match', patch: { title: '增量同步检查', subtitle: '第二阶段' } });
    await current.act({ type: 'set-overlay', patch: { tickerText: '同一份画面', ticker: true } }); await wait(1500);
    const kinds = frames.map(text => /^\{"type":"(full|patch)"/.exec(text)?.[1] ?? 'whole');
    if (index === 0) { assert.equal(kinds[0], 'full'); assert.ok(kinds.slice(1).length && kinds.slice(1).every(kind => kind === 'patch'), kinds.join()); const graphics = frames.find(text => text.includes('同一份画面') && text.startsWith('{"type":"patch"')); assert.ok(graphics && graphics.length < frames[0].length / 10, String(graphics?.length)); }
    else assert.ok(kinds.every(kind => kind === 'whole'), kinds.join());
    assert.match(await page.evaluate(() => document.body.innerText), /增量同步检查/);
    await page.addStyleTag({ content: '*,*::before,*::after{animation:none!important;transition:none!important}' }); shots.push(await page.screenshot()); await page.close();
  }
  assert.ok(shots[0].equals(shots[1])); check('变化消息与完整状态得到逐像素相同的画面，且单次发送更小');

  {
    const view = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    await view.addInitScript(() => { window.decoded = new Set(); const decode = HTMLImageElement.prototype.decode; HTMLImageElement.prototype.decode = function () { window.decoded.add(new URL(this.src).pathname); return decode.call(this); }; });
    await view.goto(`${services[0].base}/overlay`, { waitUntil: 'load' }); await view.waitForFunction(() => window.decoded.size > 0); await wait(1200);
    const state = await (await fetch(`${services[0].base}/api/state`)).json(), ref = state.overlay.stylePack ?? { id: await view.locator('[data-style-pack]').getAttribute('data-style-pack'), revision: await view.locator('[data-style-pack]').getAttribute('data-style-revision') };
    const pack = await (await fetch(`${services[0].base}/api/style-packs/${ref.id}/${ref.revision}`)).json(), needed = new Set();
    for (const scene of [state.programScene, state.previewScene]) for (const id of [pack.scenes[scene]?.background, pack.scenes[scene]?.frame, ...Object.values({ ...pack.textures, ...pack.scenes[scene]?.textures })]) if (id) needed.add(pack.assets[id]);
    const decoded = (await view.evaluate(() => [...window.decoded])).filter(url => url.startsWith('/api/style-packs/'));
    assert.deepEqual(decoded.sort(), [...needed].sort()); assert.ok(decoded.length < Object.keys(pack.assets).length, `${decoded.length}/${Object.keys(pack.assets).length}`);
    check(`只解码正在播和待播场景的贴图（${decoded.length}/${Object.keys(pack.assets).length} 张）`); await view.close();
  }
  const current = services[0], page = await browser.newPage({ viewport: { width: 1600, height: 1000 } }), errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${current.base}/#manage`, { waitUntil: 'load' }); await page.waitForSelector('.control-main:not([inert])', { timeout: 15000 });
  await page.waitForSelector('.control-page input[type="text"], .control-page input:not([type])', { state: 'visible', timeout: 15000 }).catch(() => {});
  const show = id => page.evaluate(id => { location.hash = id; }, id);
  await show('studio'); await page.waitForSelector('.control-studio-page:not([hidden])'); await wait(600);
  await show('settings'); await page.waitForFunction(() => document.querySelector('.control-studio-page')?.hidden); await wait(1500); // A status request already on its way may still land once.
  await page.evaluate(() => { window.changed = 0; new MutationObserver(list => { window.changed += list.length; }).observe(document.querySelector('.control-studio-page'), { subtree: true, childList: true, characterData: true, attributes: true }); });
  for (const title of ['休眠一', '休眠二', '休眠三']) { await current.act({ type: 'set-match', patch: { title } }); await wait(150); }
  await wait(500);
  assert.ok(await page.evaluate(() => window.changed) <= 2, `hidden page changed ${await page.evaluate(() => window.changed)} times`); check('隐藏的导播台不再随每次更新重绘');
  await current.act({ type: 'set-phase', phase: 'draft' }); await show('studio'); await page.waitForSelector('.control-studio-page:not([hidden])');
  await page.waitForFunction(() => document.querySelector('.control-studio-page .director-phases button[aria-pressed="true"]')?.textContent.includes('BP'), undefined, { timeout: 3000 }); check('重新显示时立即采用最新状态');
  await show('settings'); await page.waitForFunction(() => document.querySelector('.control-studio-page')?.hidden);
  const field = page.locator('.settings-directory input').first(); await field.fill('推流码'); await show('studio'); await wait(200); await show('settings'); await wait(200);
  assert.equal(await field.inputValue(), '推流码'); check('切换页面后保留未提交的输入'); assert.deepEqual(errors, []);
  console.log(`通过 ${checks.length} 项`);
} finally { await browser.close(); await Promise.all(services.map(item => item.close())); }
