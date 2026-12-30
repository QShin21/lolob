// Repeatable load measurement: the real service, a synthetic match on the game's local port and the pages that listen to it.
// node scripts/measure-load.mjs [--seconds 40] [--games 10] [--clients 3] [--plain] [--live-minutes 0] [--root <checkout>]
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import https from 'node:https';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { isolatedNativeEnvironment } from './verify-native-safety.mjs';
import { reportFixture } from './report-093-fixture.mjs';

const option = (name, fallback) => { const at = process.argv.indexOf(`--${name}`); return at < 0 ? fallback : process.argv[at + 1]; };
const seconds = Number(option('seconds', 40)), games = Number(option('games', 10)), clients = Number(option('clients', 3));
const root = path.resolve(option('root', '.')), plain = process.argv.includes('--plain'), tickMs = Number(option('tick', 500));
const gamePort = 2999, wait = ms => new Promise(done => setTimeout(done, ms));
const sandbox = await mkdtemp(path.join(os.tmpdir(), 'guanlan-load-')), dataDir = path.join(sandbox, 'data'); await mkdir(dataDir);

/** History of the size seen after real matches: about 50 KB per stored result and 48 KB per recording. */
function history(state) {
  const text = length => 'x'.repeat(Math.max(0, length));
  const events = Array.from({ length: 92 }, (_, i) => ({ id: `e${i}`, type: 'kill', time: i * 20, team: i % 2 ? 'blue' : 'red', title: '击杀', detail: text(60) }));
  const economy = Array.from({ length: 264 }, (_, i) => ({ time: i * 5, blue: 2500 + i * 200, red: 2500 + i * 190, source: 'memory' }));
  const recording = i => ({ mode: 'live', ...structuredClone({ teams: state.teams.slice(0, 4), players: state.players, stats: state.stats, match: state.match, draft: state.draft }), id: `r${i}`, title: `第 ${i} 局`, createdAt: new Date(1.79e12 + i * 1e6).toISOString(), gameTime: 1320, events, economy, note: text(9000) });
  const result = i => ({ ...structuredClone({ match: state.match, draft: state.draft, teams: state.teams }), id: `r${i}`, key: `load-${i}`, seriesId: `s${i}`, game: 1, matchId: '', winner: 'blue', confirmedAt: new Date(1.79e12 + i * 1e6).toISOString(), snapshot: recording(i) });
  return { gameResults: Array.from({ length: games }, (_, i) => result(i)), recordings: Array.from({ length: games }, (_, i) => recording(i)) };
}
const state = reportFixture(); Object.assign(state, history(state));
delete state.finishedGameId; delete state.reportGameId; delete state.awaitingNextGame; state.phase = 'live'; state.programScene = 'live'; state.previewScene = 'live';
await writeFile(path.join(dataDir, 'state.json'), JSON.stringify(state));

const started = Date.now(), rate = tickMs === 500 ? 1 : 500 / tickMs;
function liveData() {
  const gameTime = 60 + (Date.now() - started) / 1000 * rate;
  return { activePlayer: { error: 'spectator' }, gameData: { gameTime, mapNumber: 11, gameMode: 'CLASSIC', gameId: 900001 },
    allPlayers: state.players.map((p, i) => ({ riotId: `P${i}#CN`, riotIdGameName: p.name, summonerName: `P${i}`, championName: p.championId, rawChampionName: `game_character_displayname_${p.championId}`, team: p.team === 'blue' ? 'ORDER' : 'CHAOS', position: ['TOP', 'JUNGLE', 'MIDDLE', 'BOTTOM', 'UTILITY'][i % 5],
      level: 1 + Math.floor(gameTime / 90), isDead: false, respawnTimer: 0, totalGold: Math.round(500 + gameTime * (6 + i / 5)), currentGold: Math.round(gameTime * 3 % 1500),
      scores: { kills: Math.floor(gameTime / 200), deaths: 1, assists: 2, creepScore: Math.floor(gameTime / 7), wardScore: gameTime / 40 },
      items: [1055, 3006, 6672, 3031, 3094, 3036].map((itemID, slot) => ({ itemID, slot, count: 1, displayName: '装备', price: 3000 })), championStats: { currentHealth: 1000 + gameTime % 500, maxHealth: 2000, resourceValue: 300, resourceMax: 500 },
      runes: { keystone: { id: 8437 }, primaryRuneTree: { id: 8400 }, secondaryRuneTree: { id: 8300 } }, summonerSpells: { summonerSpellOne: { displayName: '闪现' }, summonerSpellTwo: { displayName: '点燃' } } })),
    events: { Events: Array.from({ length: Math.min(90, Math.floor(gameTime / 15)) }, (_, i) => ({ EventID: i, EventName: 'ChampionKill', EventTime: i * 15, KillerName: `P${i % 10}`, VictimName: `P${(i + 5) % 10}`, Assisters: [] })) } };
}
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(sandbox, 'k.pem'), '-out', path.join(sandbox, 'c.pem'), '-days', '2', '-subj', '/CN=localhost'], { stdio: 'ignore' });
let polls = 0;
const game = https.createServer({ key: await readFile(path.join(sandbox, 'k.pem')), cert: await readFile(path.join(sandbox, 'c.pem')) }, (request, response) => {
  const body = request.url === '/liveclientdata/allgamedata' ? (polls++, liveData()) : undefined;
  response.writeHead(body ? 200 : 404, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(body ?? {}));
});
await new Promise((done, fail) => { game.once('error', fail); game.listen(gamePort, '127.0.0.1', done); });

const free = createServer(); await new Promise(done => free.listen(0, '127.0.0.1', done)); const { port } = free.address(); await new Promise(done => free.close(done));
const env = { ...await isolatedNativeEnvironment(sandbox), PATH: process.env.PATH, PORT: String(port), RIFTCAST_DATA_DIR: dataDir, RIFTCAST_OBS_AUTOSTART: '0', RIFTCAST_AUTO_CONNECT: '1', RIFTCAST_OFFLINE: '1', NODE_ENV: 'production' };
const service = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], { cwd: root, env, stdio: ['ignore', 'ignore', 'pipe'] });
let errors = ''; service.stderr.on('data', data => { errors += data; });
const base = `http://127.0.0.1:${port}`, page = { messages: 0, bytes: 0, parseMs: 0 };
const linux = process.platform === 'linux', proc = async file => (await readFile(`/proc/${service.pid}/${file}`, 'utf8'));
async function usage() {
  if (!linux) return {};
  const fields = (await proc('stat')).split(') ')[1].split(' '), io = await proc('io');
  return { cpu: (Number(fields[11]) + Number(fields[12])) / 100, written: Number(io.match(/^wchar: (\d+)/m)[1]), memory: Number((await proc('smaps_rollup')).match(/^Pss:\s+(\d+)/m)[1]) / 1024 };
}
const sockets = [];
try {
  for (let i = 0; ; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* starting */ } if (i > 100 || service.exitCode !== null) throw new Error(`服务没有启动：${errors.slice(-600)}`); await wait(200); }
  const { applyPatch } = await import(new URL('../shared/remote-patch.ts', import.meta.url).href).catch(() => ({}));
  for (let i = 0; i < clients; i++) {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws${plain ? '' : '?delta=1'}`); sockets.push(socket);
    let current;
    socket.on('message', data => {
      const begin = performance.now(), message = JSON.parse(data.toString()); page.messages++; page.bytes += data.length;
      current = message.type === 'full' ? message.state : message.type === 'patch' ? applyPatch(current, message.ops) : message;
      socket.current = current; page.parseMs += performance.now() - begin;
    });
  }
  await wait(4000); Object.assign(page, { messages: 0, bytes: 0, parseMs: 0 }); polls = 0;
  let saves = 0, last = 0; const watch = setInterval(async () => { const at = (await stat(path.join(dataDir, 'state.json')).catch(() => ({ mtimeMs: last }))).mtimeMs; if (at !== last) { last = at; saves++; } }, 50);
  const before = await usage(), memory = [];
  for (let i = 0; i < 8; i++) { await wait(seconds * 125); memory.push((await usage()).memory); }
  clearInterval(watch); const after = await usage(), shown = sockets[0]?.current;
  console.log(JSON.stringify({ 存档局数: games, 状态KB: Math.round((await (await fetch(`${base}/api/state`)).text()).length / 1024), 秒: seconds, 实时数据轮次: polls, 选手数: shown?.players?.length, 游戏时间: Math.round(shown?.gameTime ?? -1),
    每秒消息每页: +(page.messages / clients / seconds).toFixed(1), 每秒发送KB每页: Math.round(page.bytes / clients / seconds / 1024), 每页每秒解析ms: +(page.parseMs / clients / seconds).toFixed(1),
    服务CPU百分比: linux ? +((after.cpu - before.cpu) / seconds * 100).toFixed(1) : null, 服务内存MB: linux ? { 最低: Math.round(Math.min(...memory)), 最高: Math.round(Math.max(...memory)), 结束: Math.round(memory.at(-1)) } : null, 每秒写入KB: linux ? Math.round((after.written - before.written) / seconds / 1024) : null, 每秒保存次数: +(saves / seconds).toFixed(1) }, null, 1));
} finally {
  for (const socket of sockets) socket.terminate();
  if (service.exitCode === null) { service.kill('SIGTERM'); await Promise.race([new Promise(done => service.once('exit', done)), wait(5000)]); if (service.exitCode === null) service.kill('SIGKILL'); }
  game.close(); game.closeAllConnections(); await rm(sandbox, { recursive: true, force: true });
}
