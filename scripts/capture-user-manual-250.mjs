// Only the screens that changed in 2.5.0. Other figures stay with the revision that introduced them.
// Capture the built application with isolated data and without native device access.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { tsImport } from 'tsx/esm/api';
import { openSettingsTab } from './settings-tab.mjs';
import { browserExecutable } from './browser-executable.mjs';
import { isolatedNativeEnvironment, nativeRequestGuard } from './verify-native-safety.mjs';
import { createSyntheticAdaptersHook } from './ui-测试辅助.mjs';

const version = '2.5.0';
const out = path.resolve('docs', `user-manual-${version}`, 'images');
const evidence = path.resolve('verification-output', `user-manual-${version}`);
const modulePath = process.env.RIFTCAST_PLAYWRIGHT_MODULE;
const { chromium } = await import(modulePath ? pathToFileURL(modulePath).href : 'playwright');
const { createFixture } = await tsImport('../server/test-support/fixture.ts', import.meta.url);
await Promise.all([mkdir(out, { recursive: true }), mkdir(evidence, { recursive: true })]);
const sandbox = await mkdtemp(path.join(tmpdir(), 'riftcast-manual-250-'));
const ports = createServer().listen(0, '127.0.0.1');
await once(ports, 'listening');
const { port } = ports.address();
await new Promise(resolve => ports.close(resolve));
const base = `http://127.0.0.1:${port}`;
const errors = [], blocked = [], captures = [];
let browser, service;

async function start(seed, name, withTelemetry = false) {
  const data = path.join(sandbox, name);
  await mkdir(data);
  await writeFile(path.join(data, 'state.json'), JSON.stringify(seed));
  const fixture = withTelemetry
    ? await createSyntheticAdaptersHook({ root: process.cwd(), work: sandbox, dataDir: data, fixture: seed })
    : undefined;
  service = spawn(process.execPath, ['--import', 'tsx', ...(fixture?.importArgs ?? []), 'server/index.ts'], {
    windowsHide: true,
    env: {
      ...await isolatedNativeEnvironment(sandbox),
      ...fixture?.env,
      PORT: String(port),
      RIFTCAST_DATA_DIR: data,
      RIFTCAST_OBS_AUTOSTART: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  let log = '';
  service.stdout.on('data', bytes => log += bytes);
  service.stderr.on('data', bytes => log += bytes);
  for (let attempt = 0; attempt < 120; attempt++) {
    const health = await fetch(`${base}/api/health`).catch(() => null);
    if (health?.ok) {
      assert.equal((await health.json()).version, version);
      return;
    }
    if (service.exitCode !== null) break;
    await delay(200);
  }
  throw new Error(`Manual capture service did not start:\n${log}`);
}

async function stop() {
  if (!service || service.exitCode !== null) return;
  const closed = once(service, 'exit');
  service.send('riftcast-shutdown');
  await Promise.race([closed, delay(5000, undefined, { ref: false })]);
  if (service.exitCode === null) {
    service.kill();
    await closed;
  }
}

async function shot(page, name, target = page, installer = '') {
  await page.evaluate(() => document.fonts.ready);
  const visibleText = await (target === page ? page.locator('body') : target).innerText();
  assert.doesNotMatch(visibleText.replace(installer, ''), /riftcast/i, name);
  assert.doesNotMatch(visibleText, /裂隙曜金|演播室暗场|日光|第七套/, name);
  assert.doesNotMatch(await page.title(), /riftcast/i, name);
  await target.screenshot({ path: path.join(out, `${name}.png`), animations: 'disabled' });
  await writeFile(path.join(evidence, `${name}.txt`), visibleText);
  captures.push(name);
  console.log('Captured', name);
}

try {
  const seed = createFixture();
  seed.paused = true;
  seed.overlay.playerFeedsEnabled = false; // the default of a new installation
  await start(seed, 'console');
  browser = await chromium.launch({ headless: true, ...browserExecutable({ channel: 'msedge' }) });
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, locale: 'zh-CN', deviceScaleFactor: 1.5 });
  await context.route('**/*', route => new URL(route.request().url()).origin === base ? route.fallback() : route.abort());
  await nativeRequestGuard(blocked).attach(context);
  // The packaged runtime is absent on the capture machine. Installed copies carry it, so the figures show it present.
  await context.route('**/api/obs/engine', async route => {
    if (route.request().method() !== 'GET') return route.abort();
    const status = await (await route.fetch()).json();
    delete status.error;
    await route.fulfill({ json: { ...status, available: true } });
  });
  context.on('page', page => page.on('pageerror', error => errors.push(error.message)));
  const page = await context.newPage();
  await page.goto(base);
  await page.locator('.control-main:not([inert])').waitFor();
  await page.locator('.next-step').waitFor();
  await page.getByRole('button', { name: '风格包', exact: true }).waitFor();
  await shot(page, 'studio');
  await page.setViewportSize({ width: 1600, height: 1240 });
  await page.getByRole('button', { name: '风格包', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '风格包', exact: true });
  await dialog.locator('.style-pack-choice').filter({ hasText: '赤锋' }).click();
  await dialog.getByLabel('风格包预览节目').selectOption('live');
  await dialog.locator('[data-style-pack="crimson"][data-style-status="ready"]').waitFor();
  await delay(600);
  // Only the preview side: the pack list carries immutable author credits with the former product name.
  await shot(page, 'style-manager', dialog.locator('.style-pack-detail'));
  await dialog.getByRole('button', { name: '关闭风格包', exact: true }).click();
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '连接与输出', exact: true }).click();
  await openSettingsTab(page, '节目包装');
  await delay(400);
  await shot(page, 'graphics');
  await page.close();

  // Example values: the desktop bridge is absent in a browser, so the dialog receives a fixed download state.
  const updating = await context.newPage();
  await updating.setViewportSize({ width: 1200, height: 760 });
  await updating.goto(base);
  await updating.locator('.control-main:not([inert])').waitFor();
  await updating.evaluate(() => {
    const size = 436207616;
    const status = { phase: 'downloading', currentVersion: '2.5.0', received: size * 0.62, total: size, detail: '正在从清华云盘下载到系统下载目录',
      release: { version: '2.5.1', name: 'RiftCast-2.5.1-Setup-x64.exe', size, publishedAt: '' } };
    window.riftcastDesktop = { update: async () => status };
  });
  await updating.getByRole('button', { name: '检查更新', exact: true }).click();
  await updating.getByText('正在从清华云盘下载到系统下载目录').waitFor();
  await shot(updating, 'update', updating.locator('.app-operation-dialog'), 'RiftCast-2.5.1-Setup-x64.exe');
  await updating.close();
  await stop();

  // Programme pages use labelled synthetic telemetry over a plain backdrop in place of the game picture.
  for (const scene of ['live', 'gold-ranking']) {
    const programme = createFixture();
    programme.overlay.playerFeedsEnabled = false;
    programme.programScene = programme.previewScene = scene;
    await start(programme, scene, true);
    const output = await context.newPage();
    await output.setViewportSize({ width: 1920, height: 1080 });
    await output.goto(`${base}/overlay`);
    await output.locator('[data-style-status="ready"]').first().waitFor();
    await output.addStyleTag({ content: 'html,body,#root{background:radial-gradient(circle at 50% 35%,#2f4a44,#16211f)!important}' });
    await delay(2500);
    await shot(output, scene);
    await output.close();
    await stop();
  }

  assert.deepEqual(errors, []);
  assert.deepEqual(blocked, []);
  await writeFile(path.join(evidence, 'capture.json'), JSON.stringify({ version, captures, errors, blocked }, null, 2) + '\n');
} finally {
  await browser?.close();
  await stop();
  await rm(sandbox, { recursive: true, force: true, maxRetries: 5 });
}
