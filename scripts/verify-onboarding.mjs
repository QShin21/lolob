// A newcomer's path through the real service: empty install, quick match, TAKE, then the automatic director.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { browserExecutable } from './browser-executable.mjs';
import { createSyntheticAdaptersHook } from './ui-测试辅助.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), evidence = path.join(root, 'verification-output', 'onboarding');
await mkdir(evidence, { recursive: true });
const { chromium } = await import(process.env.RIFTCAST_PLAYWRIGHT_MODULE ? pathToFileURL(process.env.RIFTCAST_PLAYWRIGHT_MODULE).href : 'playwright');
const dir = await mkdtemp(path.join(tmpdir(), 'riftcast-onboarding-')), synthetic = await createSyntheticAdaptersHook({ root, work: dir });
const port = 42000 + Math.floor(Math.random() * 8000), base = `http://127.0.0.1:${port}`;
const child = spawn(process.execPath, ['--import', 'tsx', ...synthetic.importArgs, 'server/index.ts'], { cwd: root, windowsHide: true, stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  env: { ...process.env, ...synthetic.env, PORT: String(port), ENABLE_LAN: '0', RIFTCAST_DATA_DIR: dir, RIFTCAST_AUTO_CONNECT: '0', RIFTCAST_OBS_AUTOSTART: '0', RIFTCAST_OFFLINE: '1' } });
const checks = [], errors = [], wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const state = async () => (await fetch(base + '/api/state')).json();
const until = async (check, label, limit = 12000) => { for (const end = Date.now() + limit; Date.now() < end; await wait(150)) if (await check()) return; throw new Error(label + ' ' + JSON.stringify(await state().then(s => [s.phase, s.previewScene, s.programScene]))); };
let browser;
try {
  await until(async () => fetch(base + '/api/health').then(r => r.ok, () => false), 'service start', 20000);
  browser = await chromium.launch({ headless: true, ...browserExecutable({ channel: process.env.RIFTCAST_BROWSER_CHANNEL || 'msedge' }) });
  const page = await (await browser.newContext({ viewport: { width: 1366, height: 768 }, locale: 'zh-CN' })).newPage(); page.on('pageerror', e => errors.push(e.message));
  // The page reads engine facts from HTTP; the synthetic adapter only stands in for the OBS connection.
  await page.route('**/api/obs/engine', route => route.fulfill({ json: { mode: 'embedded', available: true, running: true, connected: true, version: 'SYNTHETIC', streamActive: false, recordActive: false, sceneName: '', inputs: [] } }));
  await page.goto(base + '/#studio'); const bar = page.locator('.next-step'), step = id => page.locator(`.next-step[data-step="${id}"]`).waitFor();
  const post = (url, body) => page.evaluate(async ([url, body]) => { const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-seat-token': sessionStorage.getItem('riftcast-seat-token') }, body: JSON.stringify(body) }); const value = await r.json(); if (!r.ok) throw new Error(value.error); return value; }, [url, body]);
  const action = async body => post('/api/action', { ...body, requestId: crypto.randomUUID(), expectedConfigVersion: (await state()).production.configVersion });
  await bar.waitFor(); assert.deepEqual((await state()).production.automation, { director: 'prepare', nextGame: true, checks: true });
  await page.waitForFunction(() => sessionStorage.getItem('riftcast-seat-token')); await post('/api/connect', { target: 'obs' });
  await step('match'); await bar.getByRole('button', { name: '快速开赛', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '快速开赛' });
  await dialog.getByLabel('蓝色方').fill('甲队'); await dialog.getByLabel('红色方').fill('乙队'); await page.screenshot({ path: path.join(evidence, 'quick-match.png') }); await dialog.getByLabel('红色方').press('Enter');
  await step('take'); assert.deepEqual((await state()).teams.map(t => t.name), ['甲队', '乙队']); await page.screenshot({ path: path.join(evidence, 'match-ready.png') });
  await bar.getByRole('button', { name: '切入节目', exact: true }).click(); await step('go-live');
  checks.push('an empty install reaches a loaded match and a programme TAKE with two names and three presses');

  await wait(5200); await action({ type: 'set-phase', phase: 'draft' });
  await until(async () => (await state()).previewScene === 'draft', 'prepare BP'); await wait(3500); assert.equal((await state()).programScene, 'standby');
  await step('take'); checks.push('the default prepares BP in the preview and leaves the programme to a person');
  await action({ type: 'set-phase', phase: 'pregame' }); await bar.getByRole('button', { name: '全自动', exact: true }).click(); await action({ type: 'preview-scene', scene: 'standby' });
  await wait(5200);
  await post('/api/action', { type: 'quick-match', blueName: '甲队', redName: '丙队', format: 'BO1', requestId: crypto.randomUUID(), expectedConfigVersion: (await state()).production.configVersion });
  await action({ type: 'set-phase', phase: 'draft' });
  await until(async () => (await state()).programScene === 'draft', 'automatic BP');
  const audit = (await state()).production.audit.filter(entry => entry.actor === '自动导播'); assert.ok(audit.length >= 2, 'automatic changes are attributed');
  checks.push('fully automatic mode, once chosen, takes BP to the programme and records who did it');
  await action({ type: 'preview-scene', scene: 'schedule' }); await action({ type: 'take', scene: 'schedule' }); await wait(6500);
  const after = await state(); assert.equal(after.programScene, 'schedule'); assert.equal(after.previewScene, 'schedule');
  checks.push('a picture taken by a person stays on air for the rest of the stage');
  const network = await post('/api/network', { enabled: true }), lan = network.urls[0] && new URL(network.urls[0]).origin;
  if (lan) {
    const read = headers => fetch(lan + '/api/state', { headers }); assert.equal((await read({})).status, 401); assert.equal((await read({ cookie: 'guanlan-lan-read=wrong' })).status, 401);
    const paired = await read({ 'X-Control-Token': network.controlToken }), cookie = paired.headers.get('set-cookie').split(';')[0]; assert.equal(paired.status, 200); assert.equal((await read({ cookie })).status, 200);
    assert.equal((await fetch(lan + '/api/action', { method: 'POST', headers: { cookie, 'Content-Type': 'application/json' }, body: '{"type":"take"}' })).status, 401);
    checks.push('the LAN switch answers paired devices only, and the reading cookie cannot change anything');
  }
  assert.equal((await post('/api/network', { enabled: false })).enabled, false); if (lan) await assert.rejects(fetch(lan + '/api/health'));
  await page.screenshot({ path: path.join(evidence, 'automatic.png') }); assert.deepEqual(errors, []);
  await writeFile(path.join(evidence, 'report.json'), JSON.stringify({ status: 'passed', checks, errors }, null, 2)); console.log(JSON.stringify({ status: 'passed', checks }));
} finally {
  await browser?.close(); child.kill(); await new Promise(resolve => child.exitCode === null ? child.once('exit', resolve) : resolve()); await rm(dir, { recursive: true, force: true });
}
