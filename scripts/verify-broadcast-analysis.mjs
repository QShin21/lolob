import { browserExecutable } from './browser-executable.mjs';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { tsImport } from 'tsx/esm/api';

const { chromium } = await import(pathToFileURL(process.env.RIFTCAST_PLAYWRIGHT_MODULE).href);
const { createFixture } = await tsImport('../server/test-support/fixture.ts', import.meta.url);
const { productionKey } = await tsImport('../shared/production.ts', import.meta.url);
const fixture = createFixture();
fixture.phase = 'live'; fixture.gameTime = 600; fixture.programScene = 'live'; fixture.production = undefined;
fixture.connections.live = { status: 'connected', detail: 'synthetic', updatedAt: new Date().toISOString() };
fixture.gameClock = { source: 'live', gameTime: 600, sampledAt: new Date().toISOString(), speed: 1, paused: true, sessionId: 'analysis-fixture', discontinuity: 0, matchKey: productionKey(fixture), validForMs: 600000 };
fixture.players.forEach((p, i) => {
  p.gold = 6000 + i * 200; p.currentGold = 400; p.goldSource = 'api'; p.goldSampledAt = new Date().toISOString();
  p.statsGameTime = 600; p.statsAvailable = true;
  p.telemetry = { source: 'api', gameTime: 600, sampledAt: new Date().toISOString(), validForMs: 600000 };
  p.telemetryDamage = { toChampions: 10000 + i * 600, physicalToChampions: 6000 + i * 300, magicToChampions: 3500 + i * 250, trueToChampions: 500 + i * 50 }; p.telemetryDamageSource = 'api';
});
fixture.fightSegment = { id: 'fixture', key: productionKey(fixture), active: false, startedAt: 580, endedAt: 600, lastTime: 600, clockSession: 'analysis-fixture', discontinuity: 0, players: {}, samples: Array.from({ length: 21 }, (_, i) => ({ time: 580 + i, blue: i === 11 ? null : i * 350, red: i * 420 })) };
fixture.events = [{ id: 'kill', time: 597, type: 'ChampionKill', text: '山岚 击杀 赤霄', actor: '山岚', victim: '赤霄', assistants: ['追风', '星河'], team: 'blue' }, { id: 'multi', time: 598, type: 'Multikill', text: '山岚 三杀', actor: '山岚', streak: 3, team: 'blue' }, { id: 'inhib', time: 580, type: 'InhibKilled', objective: 'Barracks_T2_C1', text: '红方中路水晶被摧毁', team: 'blue' }];
const dir = path.resolve('verification-output/broadcast-analysis'); await mkdir(dir, { recursive: true });
await writeFile(path.join(dir, 'index.html'), '<html><head><meta charset="utf-8"/></head><body><div id="root"></div><script type="module" src="./entry.tsx"></script></body></html>');
await writeFile(path.join(dir, 'entry.tsx'), `import React,{useState} from 'react';import{createRoot}from'react-dom/client';import{BroadcastAnalysis,BroadcastEventLayer,GlobalScoreboard,LiveLFrame}from'/src/components/BroadcastAnalysis';const initial=${JSON.stringify(fixture)};function App(){const[state,setState]=useState(initial),[mode,setMode]=useState('gold-efficiency');window.fixture={mode:setMode,swapGold:()=>setState(s=>({...s,players:s.players.map((p,i,all)=>({...p,gold:all[(i+5)%10].gold}))})),lframe:()=>setState(s=>({...s,overlay:{...s.overlay,lFrame:true}})),stale:()=>setState(s=>({...s,connections:{...s.connections,live:{...s.connections.live,updatedAt:'2000-01-01'}}})),refresh:()=>setState(s=>({...s,connections:{...s.connections,live:{...s.connections.live,updatedAt:new Date().toISOString()}},players:s.players.map(p=>({...p,goldSampledAt:new Date().toISOString()}))}))};return <main style={{position:'relative',containerType:'inline-size',width:1920,height:1080,transformOrigin:'top left',transform:'scale('+innerWidth/1920+')',background:'#243646'}}>{state.overlay.lFrame?<LiveLFrame state={state} champions={[]}/>:<GlobalScoreboard state={state}/>}<BroadcastEventLayer state={state} killFeed announcer inhibitors/><BroadcastAnalysis state={state} champions={[]} mode={mode}/></main>}document.body.style.margin='0';document.body.style.overflow='hidden';createRoot(document.getElementById('root')).render(<App/>);`);
const server = await createServer({ configFile: false, cacheDir: path.join(dir, 'vite-cache'), plugins: [react()], server: { host: '127.0.0.1', port: 0 } }); await server.listen();
let browser; const errors = [], checks = [];
try {
  browser = await chromium.launch({ headless: true, ...browserExecutable() });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } }); page.on('pageerror', e => errors.push(e.message));
  const url = `http://127.0.0.1:${server.httpServer.address().port}/verification-output/broadcast-analysis/index.html`;
  await page.goto(url); await page.locator('.ba-player').first().waitFor();
  assert.equal(await page.locator('.ba-kill-feed>div').count(), 1);
  assert.equal(await page.locator('.ba-assistants').innerText(), '助攻 · 追风 · 星河');
  assert.equal(await page.locator('.ba-announcement strong').innerText(), '三杀');
  assert.equal(await page.locator('.ba-inhibitors b').innerText(), '04:40');
  for (const mode of ['gold-efficiency', 'participation', 'damage', 'damage-composition', 'experience', 'teamfight-timeline']) {
    await page.evaluate(mode => { window.fixture.refresh(); window.fixture.mode(mode); }, mode);
    await page.locator(`.analysis-${mode}`).waitFor();
    if (mode !== 'teamfight-timeline') assert.equal(await page.locator('.ba-player').count(), 10);
    else assert.equal(await page.locator('.ba-path.blue line').count(), 18);
    const rect = await page.locator('.broadcast-analysis').boundingBox();
    assert(rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= 1920 && rect.y + rect.height <= 1080);
    const overflow = await page.locator('.ba-player-data>div:first-child').evaluateAll(nodes => nodes.some(n => n.scrollWidth > n.clientWidth + 2));
    assert.equal(overflow, false);
    await page.screenshot({ path: path.join(dir, `${mode}.png`) }); checks.push(`${mode}: bounded, ten players or gap-aware timeline`);
  }
  await page.evaluate(() => { window.fixture.mode('damage'); window.fixture.stale(); });
  await page.waitForFunction(() => document.querySelectorAll('.ba-player[data-available=false]').length === 10);
  assert.equal(await page.locator('.ba-kill-feed,.ba-announcement,.ba-inhibitors').count(), 0);
  checks.push('stale samples show ten unavailable values and clear live event graphics');
  await page.setViewportSize({ width: 1280, height: 720 }); await page.reload();
  await page.locator('.broadcast-analysis').waitFor();
  const small = await page.locator('.broadcast-analysis').boundingBox();
  assert(small.x >= 0 && small.y >= 0 && small.x + small.width <= 1281 && small.y + small.height <= 721);
  await page.screenshot({ path: path.join(dir, 'gold-efficiency-1280.png') });
  await page.evaluate(() => { const m = document.querySelector('main'); m.style.width = '1280px'; m.style.height = '720px'; m.style.transform = 'none'; window.fixture.refresh(); });
  const adaptive = await page.locator('.broadcast-analysis').boundingBox();
  assert(adaptive.width > 800 && adaptive.x >= 0 && adaptive.x + adaptive.width <= 1280 && adaptive.y + adaptive.height <= 720);
  const board = await page.locator('.ba-global-scoreboard').boundingBox(), clock = await page.locator('.ba-global-center').boundingBox();
  // The team plates run under the clock; their last figure must stay clear of it.
  const teamEnd = await page.locator('.ba-global-team.blue > b').boundingBox();
  assert(teamEnd.x + teamEnd.width < clock.x + 3 && clock.x + clock.width < board.x + board.width);
  // The chevron opens towards the side that is ahead and points at the side with less gold.
  const arrow = () => page.locator('.ba-global-center .hud-lead').evaluate(node => ({
    side: node.className.replace('hud-lead ', ''), label: node.getAttribute('aria-label'), text: node.textContent,
    before: getComputedStyle(node, '::before').content, after: getComputedStyle(node, '::after').content, flip: getComputedStyle(node, '::before').transform,
  }));
  const red = await arrow();
  assert.equal(red.side, 'red'); assert.match(red.label, /^红方经济领先 /); assert.match(red.text, /^\+[0-9.]+K$/);
  assert.equal(red.before, '""'); assert.equal(red.after, 'none'); assert.match(red.flip, /^matrix\(-1/);
  await page.evaluate(() => window.fixture.swapGold()); await page.locator('.ba-global-center .hud-lead.blue').waitFor();
  const blue = await arrow();
  assert.match(blue.label, /^蓝方经济领先 /); assert.equal(blue.after, '""'); assert.equal(blue.before, 'none');
  checks.push('gold chevron points at the side with less gold, on both leads');
  checks.push('analysis and scoreboard adapt to a real 1280px container without an outer scale');
  await page.evaluate(() => { window.fixture.mode('off'); window.fixture.lframe(); });
  const footer = await page.locator('.llf-footer').boundingBox(), roster = await page.locator('.llf-rosters').boundingBox();
  assert(Math.abs(roster.width - 280 / 1920 * 1280) < 1); assert(Math.abs(footer.y - 922.5 / 1920 * 1280) < 1);
  assert(footer.x + footer.width <= 1280 && footer.y + footer.height <= 721);
  const inhib = await page.locator('.ba-inhibitors').boundingBox(); assert(inhib.x >= roster.width);
  await page.evaluate(() => window.fixture.mode('damage-composition'));
  const withinGame = await page.locator('.broadcast-analysis').boundingBox(); assert(withinGame.x >= roster.width && withinGame.y + withinGame.height <= footer.y);
  await page.evaluate(() => window.fixture.mode('off'));
  await page.screenshot({ path: path.join(dir, 'l-frame-1280.png') });
  checks.push('L-frame uses the same game rectangle as the OBS transform at 1280px');
  await page.evaluate(() => window.fixture.mode('off')); await page.waitForFunction(() => !document.querySelector('.broadcast-analysis'));
  checks.push('1280x720 canvas scaling stays bounded; off removes the analysis panel');
  assert.deepEqual(errors, []);
  await writeFile(path.join(dir, 'report.json'), JSON.stringify({ status: 'passed', scope: 'Synthetic browser rendering; live client and OBS acceptance separate', checks, errors }, null, 2));
  console.log(JSON.stringify({ status: 'passed', checks, output: dir }));
} finally { await browser?.close(); await server.close(); }
