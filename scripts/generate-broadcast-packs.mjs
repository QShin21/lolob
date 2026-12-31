// Deterministic artwork for the ten built-in tournament looks. Every shape is authored here;
// no league, publisher or tournament artwork is used.
// usage: node --import tsx scripts/generate-broadcast-packs.mjs [--check]
import path from 'node:path';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { STYLE_SCENES, STYLE_SURFACES } from '../shared/style-packs.ts';
import { validateStyleManifest } from '../server/style-packs.ts';
import { writeStyleZip } from '../server/style-pack-zip.ts';
import template from './style-palette-template.json' with { type: 'json' };

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const catalogPath = path.join(root, 'shared/style-pack-catalog.json'), artPath = path.join(root, 'public/style-packs');
const digest = value => createHash('sha256').update(value).digest('hex');
const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
const mix = (a, b, t) => '#' + rgb(a).map((v, i) => Math.round(v + (rgb(b)[i] - v) * t).toString(16).padStart(2, '0')).join('');

/** All 128 v1 keys follow seven core colours, so no graphic falls back to another pack. */
function palette(core) {
  const { ink, panel, paper, muted, blue, red, accent } = core;
  const roles = { '#f6efdf': paper, '#c2b9a5': muted, '#aaa392': mix(muted, ink, .18), '#86c9ef': blue, '#ee9b90': red, '#d9b56e': accent };
  const light = hex => rgb(hex).reduce((sum, v) => sum + v, 0) / 3, low = light(template.ink), high = light(template.panel);
  const result = {};
  for (const [key, value] of Object.entries(template)) {
    const base = value.length === 7 || value.length === 9 ? value.slice(0, 7) : '', alpha = value.slice(7);
    if (roles[base]) result[key] = roles[base] + alpha;
    else if (base && light(base) <= high + 3) result[key] = mix(ink, panel, Math.max(0, Math.min(1, (light(base) - low) / (high - low)))) + alpha;
    else result[key] = value;
  }
  const tint = mix(ink, paper, .16);
  return { ...result, ...core, line: mix(accent, paper, .35) + '40', cfff: '#ffffff',
    // Report pages and line-ups follow the same core colours as the other pages.
    c17191e: paper, cf4f0e3: ink, cfaf9f5: mix(ink, panel, .4), c65665f: muted, c141414: paper, c20278c: blue, cb3a457: red,
    c090909: panel, c22298b: mix(ink, blue, .2), cb5ab76: mix(ink, red, .2), cffffff60: paper + '30', cb8a263: accent, c363735: muted, c66685e: muted,
    c191d27: paper, c24278d: blue, cb6a459: red, c62625c: muted, c5b5c56: muted, c333: paper, cd9d8d4: tint, c999: tint, caaa: tint,
    c555: muted, c45484a: muted, c192735: panel, ceae9e3: tint, c222: paper,
    c000: ink, c242b29: panel, cf4f8fa: paper, c36c8ff: blue, cff555b: red, ce2c58c: accent };
}

const svg = body => `<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080">${body}</svg>`;
const glow = (id, x, y, r, colour, opacity) => `<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${x}" cy="${y}" r="${r}"><stop offset="0" stop-color="${colour}" stop-opacity="${opacity}"/><stop offset="1" stop-color="${colour}" stop-opacity="0"/></radialGradient>`;
/** stops: [offset, colour, opacity] */
const linear = (id, stops, x1 = 0, y1 = 0, x2 = 1, y2 = 0) => `<linearGradient id="${id}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}">${stops.map(([o, c, a = 1]) => `<stop offset="${o}" stop-color="${c}" stop-opacity="${a}"/>`).join('')}</linearGradient>`;
/** Tables of figures cover these pages, so the artwork steps back everywhere but at the edges. */
const quiet = (ink, amount) => `<defs><filter id="soft" x="-30%" y="-50%" width="160%" height="200%"><feGaussianBlur stdDeviation="110"/></filter></defs><rect x="20" y="20" width="1880" height="1040" fill="${ink}" opacity="${amount}" filter="url(#soft)"/>`;
const full = fill => `<rect width="1920" height="1080" fill="${fill}"/>`;
const range = (n, draw) => Array.from({ length: n }, (_, i) => draw(i)).join('');
/** Small repeatable generator; each scene has its own seed. */
const random = seed => () => { seed = seed * 16807 % 2147483647; return seed / 2147483647; };

/** One painter per look; `scene` is 0 standby, 1 line-up, 2 schedule, 3 report. */
const art = {
  'lpl-2026'({ ink, accent, blue, red }, scene) {
    const x = [980, 1480, 1240, 1520][scene], slab = (left, width, fill, opacity = 1) => `<path d="M${left} 1080L${left + 300} 0h${width}L${left + width} 1080z" fill="${fill}" opacity="${opacity}"/>`;
    return `<defs>${linear('i', [[0, '#1b22a0'], [1, '#070a3a']], 0, 0, 0, 1)}${linear('j', [[0, '#0b0f52', .9], [1, '#0b0f52', 0]], 1, 0, 0, 0)}${glow('g', x + 500, 200, 900, '#2a35d6', .35)}</defs>
      ${full(ink)}${slab(x - 900, 900, 'url(#j)', .55)}${slab(x, 1200, 'url(#i)', .82)}${slab(x + 96, 5, accent)}${slab(x + 122, 26, '#ffffff', .07)}${slab(x + 420, 190, '#000', .22)}${full('url(#g)')}
      ${range(9, i => slab(x + 690 + i * 22, 6, '#ffffff', +(.12 - i * .011).toFixed(3)))}<rect y="1066" width="960" height="14" fill="${blue}"/><rect x="960" y="1066" width="960" height="14" fill="${red}"/>`;
  },
  'worlds-2026'({ ink, blue, red }, scene) {
    const cx = [1380, 960, 1500, 960][scene], base = [1180, 1240, 1160, 1260][scene];
    const arch = (w, i) => { const top = base - w * 1.32; return `<path d="M${cx - w} 1100V${top + w}A${w} ${w} 0 0 1 ${cx + w} ${top + w}V1100" fill="none" stroke="url(#s)" stroke-width="${i % 3 === 0 ? 5 : 1.5}" opacity="${(i % 3 === 0 ? .95 - i * .06 : .4 - i * .02).toFixed(3)}"/>`; };
    return `<defs>${linear('s', [[0, blue], [.5, '#7b3dff'], [1, red]])}${glow('a', cx, base - 180, 760, '#2348ff', .62)}${glow('b', cx, base, 420, '#8fa4ff', .4)}${linear('v', [[0, ink, 0], [1, ink]], 0, 0, 0, 1)}<filter id="f" x="-30%" y="-50%" width="160%" height="200%"><feGaussianBlur stdDeviation="22"/></filter></defs>
      ${full(ink)}${full('url(#a)')}<g filter="url(#f)" opacity=".75">${arch(300, 0)}</g>${full('url(#b)')}${[300, 340, 384, 470, 530, 592, 720, 800, 890, 1060].map(arch).join('')}<rect y="700" width="1920" height="380" fill="url(#v)" opacity=".75"/>`;
  },
  'worlds-2024'({ ink, panel, accent, blue }, scene) {
    const cx = [960, 1560, 260, 960][scene], cy = [1240, 180, 980, -160][scene];
    return `<defs>${glow('a', cx, cy, 1500, '#1d4f7e', .75)}${glow('b', cx, cy, 700, blue, .22)}${linear('m', [[0, panel, .9], [1, ink, .2]], 0, 0, 1, 1)}</defs>${full(ink)}${full('url(#a)')}
      ${range(11, i => { const r = 330 + i * 118; return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${i % 4 === 1 ? accent : '#8fc4ea'}" stroke-opacity="${(i % 4 === 1 ? .55 : .2 - i * .012).toFixed(3)}" stroke-width="${i % 4 === 1 ? 2.5 : i % 3 === 0 ? 34 : 1.5}" ${i % 3 === 0 ? `stroke-dasharray="${Math.round(r * 1.1)} ${Math.round(r * .5)}" stroke-dashoffset="${i * 210}" style="stroke-opacity:.075"` : ''}/>`; })}${full('url(#b)')}<rect y="820" width="1920" height="260" fill="${ink}" opacity=".35"/>`;
  },
  'msi-2025'({ ink, panel, accent }, scene) {
    const next = random(7151 + scene * 97), starts = [[1960, 120, 2.7], [-40, scene === 2 ? 880 : 980, -.35], [1960, 980, 3.5]].slice(0, [3, 2, 3, 2][scene]);
    const crack = (x, y, angle, width, length, depth) => { const left = [], right = [], twigs = []; for (let i = 0; i <= length; i++) { const w = width * (1 - i / length) * (.45 + next()); left.push([x + Math.sin(angle) * w, y - Math.cos(angle) * w]); right.unshift([x - Math.sin(angle) * w, y + Math.cos(angle) * w]);
        if (depth && i > 1 && next() < .5) twigs.push(crack(x, y, angle + (next() < .5 ? .8 : -.8) + next() * .4 - .2, width * .42, Math.round(length * .55), depth - 1));
        const step = 52 + next() * 74, bend = angle + (next() - .5) * 1.7; x += Math.cos(bend) * step; y += Math.sin(bend) * step; }
      return `<path d="M${[...left, ...right].map(p => p.map(v => v.toFixed(1)).join(' ')).join('L')}Z"/>${twigs.join('')}`; };
    return `<defs>${glow('a', 1700, 200, 1100, accent, .26)}${glow('b', 200, 1000, 900, '#7a3cff', .2)}${linear('p', [[0, panel], [1, ink]], 1, 0, 0, 1)}<radialGradient id="m" cx=".46" cy=".52" r=".62"><stop offset=".45" stop-color="#fff" stop-opacity=".1"/><stop offset=".8" stop-color="#fff" stop-opacity=".5"/><stop offset="1" stop-color="#fff"/></radialGradient><mask id="k"><rect width="1920" height="1080" fill="url(#m)"/></mask><pattern id="g" width="6" height="6" patternUnits="userSpaceOnUse"><path d="M0 6L6 0" stroke="#fff" stroke-opacity=".028"/></pattern></defs>
      ${full(ink)}${full('url(#p)')}${full('url(#a)')}${full('url(#b)')}<g fill="${accent}" mask="url(#k)">${starts.map(([x, y, a], i) => crack(x, y, a, 19 - i * 4, 11 - i * 2, 2)).join('')}</g>${full('url(#g)')}`;
  },
  'first-stand-2026'({ ink, accent }, scene) {
    const plum = '#5a0f3a', cream = '#f6ead9', shift = [0, 260, -140, 320][scene], shard = (points, fill, opacity = 1) => `<path d="M${points.map(([x, y]) => `${x + shift} ${y}`).join('L')}Z" fill="${fill}" opacity="${opacity}"/>`;
    return `<defs>${linear('o', [[0, '#b8420f'], [1, '#e23c10']], 0, 0, 1, 1)}${linear('p', [[0, '#7a1650'], [1, ink]], 1, 0, 0, 1)}${linear('h', [[0, ink, .86], [.7, ink, .7], [1, ink, 0]], 0, 0, 0, 1)}${linear('f', [[0, ink, 0], [.3, ink, .7], [1, ink, .86]], 0, 0, 0, 1)}</defs>${full(ink)}<path d="M0 0H1920V1080H0z" fill="url(#p)" opacity=".75"/>
      ${shard([[1500, -20], [2300, -20], [2300, 620]], 'url(#o)')}${shard([[1290, -20], [1452, -20], [2300, 720], [2300, 980]], plum)}${shard([[1236, -20], [1262, -20], [2300, 1130], [2300, 1190]], cream, scene ? .3 : .55)}
      ${shard([[1010, -20], [1130, -20], [1720, 1100], [1640, 1100]], '#2b0719', .7)}${shard([[-600, 1100], [-600, 760], [210, 1100]], 'url(#o)')}${shard([[-600, 700], [-600, 660], [430, 1100], [350, 1100]], cream, .22)}${shard([[640, 1100], [980, 560], [1010, 1100]], accent, .16)}<rect width="1920" height="190" fill="url(#h)"/><rect y="900" width="1920" height="180" fill="url(#f)"/>`;
  },
  'lck-2026'({ ink }, scene) {
    const x = [1500, 300, 1560, 960][scene], y = [260, 200, 820, 120][scene];
    return `<defs>${linear('b', [[0, '#5b27d8'], [.55, '#2a1590'], [1, '#110938']], 0, 0, 1, 1)}${glow('p', x, y, 900, '#ff4fc8', .42)}${glow('i', 1920 - x, 1080 - y, 1000, '#3a6bff', .4)}${linear('w', [[0, '#ffffff', .16], [1, '#ffffff', 0]], 0, 0, 1, 1)}${linear('l', [[0, '#ff5ad0'], [1, '#8c5bff', .2]])}</defs>${full(ink)}${full('url(#b)')}${full('url(#p)')}${full('url(#i)')}
      ${range(4, i => `<rect x="${x - 720 + i * 190}" y="${y - 560 + i * 60}" width="1180" height="1180" rx="260" transform="rotate(24 ${x} ${y})" fill="url(#w)" opacity="${(.5 - i * .1).toFixed(2)}"/>`)}<rect y="1070" width="1920" height="10" fill="url(#l)"/>`;
  },
  'kespa-2026'({ ink, blue }, scene) {
    const x = [1460, 1700, 240, 960][scene];
    return `<defs>${linear('b', [[0, '#ffffff'], [.5, '#ececfd'], [1, '#cfd3fb']], 0, 0, 1, 1)}${glow('a', x, 160, 820, '#a79ff5', .62)}${glow('c', 1920 - x, 1040, 900, blue, .24)}${linear('w', [[0, '#ffffff', .95], [1, '#ffffff', .12]], 0, 0, 1, 1)}</defs>${full(ink)}${full('url(#b)')}${full('url(#a)')}${full('url(#c)')}
      ${range(5, i => `<path d="M${-200 + i * 520} 1080L${240 + i * 520} 0h${150 - i * 14}L${-50 + i * 506} 1080z" fill="url(#w)" opacity="${(.42 - i * .05).toFixed(2)}"/>`)}<circle cx="${x}" cy="160" r="330" fill="none" stroke="#fff" stroke-width="56" opacity=".5"/><circle cx="${x}" cy="160" r="470" fill="none" stroke="#fff" stroke-width="3" opacity=".9"/>`;
  },
  'ewc-2025'({ ink, panel, accent }, scene) {
    const x = [420, 1180, 1320, 700][scene], slab = (left, width, fill, opacity = 1) => `<path d="M${left} 1080L${left + 420} 0h${width}L${left + width} 1080z" fill="${fill}" opacity="${opacity}"/>`;
    return `<defs>${linear('p', [[0, '#3c3f44'], [1, ink]], 0, 0, 0, 1)}${linear('w', [[0, '#ffffff', .16], [1, '#ffffff', .02]], 0, 0, 0, 1)}${glow('g', 1600, 60, 900, accent, .16)}<pattern id="d" width="16" height="16" patternUnits="userSpaceOnUse"><path d="M0 16L6 0" stroke="#fff" stroke-opacity=".03"/></pattern></defs>${full(ink)}${full('url(#p)')}${full('url(#d)')}
      ${slab(x - 520, 420, panel, .8)}${slab(x, 640, 'url(#w)')}${slab(x + 668, 8, accent)}${slab(x + 700, 60, '#ffffff', .05)}${slab(x + 1040, 420, '#000', .18)}${full('url(#g)')}<rect y="1072" width="1920" height="8" fill="${accent}"/>`;
  },
  'lec-2026'({ ink, blue, red }, scene) {
    const next = random(2503 + scene * 71), spikes = (side, count, reach) => { let y = -40, d = side ? 'M1940 -40' : 'M-20 -40'; const edge = side ? 1940 : -20, dir = side ? -1 : 1; for (let i = 0; i < count; i++) { const h = 1160 / count; d += `L${edge} ${y.toFixed(0)}L${(edge + dir * reach * (.35 + next() * .85)).toFixed(0)} ${(y + h * (.35 + next() * .4)).toFixed(0)}`; y += h; } return d + `L${edge} 1120Z`; };
    const reach = [560, 330, 430, 330][scene], rim = [112, 84, 84, 84][scene]; // bright spikes stay in the page margin
    return `<defs>${linear('t', [[0, blue], [1, mix(blue, ink, .35)]])}${linear('o', [[0, mix(red, ink, .35)], [1, red]])}${glow('a', 100, 540, 1000, blue, .26)}${glow('b', 1820, 540, 1000, red, .24)}</defs>${full(ink)}${full('url(#a)')}${full('url(#b)')}
      <path d="${spikes(false, 11, reach * 1.35)}" fill="${blue}" opacity=".18"/><path d="${spikes(true, 11, reach * 1.35)}" fill="${red}" opacity=".18"/><path d="${spikes(false, 14, rim * .62)}" fill="url(#t)"/><path d="${spikes(true, 14, rim * .62)}" fill="url(#o)"/>`;
  },
  'lcs-2026'({ ink, panel, accent, red }, scene) {
    const next = random(9091 + scene * 43), size = 148, height = size * .866, cells = [], light = [1500, 260, 1640, 960][scene];
    for (let row = -1; row < 10; row++) for (let col = -1; col < 28; col++) { const x = col * size / 2 + (row % 2 ? size / 2 : 0), y = row * height, up = (col + row) % 2 === 0, near = Math.max(0, 1 - Math.hypot(x - light, y - 380) / 1100), a = near * near * next() * 1.1;
      if (a > .02) cells.push(`<path d="${up ? `M${x} ${y + height}l${size / 2} ${-height}l${size / 2} ${height}z` : `M${x} ${y}h${size}l${-size / 2} ${height}z`}" fill="${next() < .07 ? red : accent}" opacity="${(a * .55).toFixed(3)}"/>`); }
    return `<defs>${linear('b', [[0, panel], [1, ink]], 1, 0, 0, 1)}${glow('a', light, 380, 1100, '#1f63ff', .75)}${linear('l', [[0, accent, 0], [.5, accent], [1, accent, 0]])}</defs>${full(ink)}${full('url(#b)')}${full('url(#a)')}${cells.join('')}<path d="M${light - 420} 1080L${light} 352L${light + 420} 1080" fill="none" stroke="${accent}" stroke-opacity=".5" stroke-width="3"/><rect y="1074" width="1920" height="6" fill="url(#l)"/>`;
  },
};

/** Looks whose artwork carries them keep more of it; bright ones keep less. */
const QUIET = { 'worlds-2026': [0, .4, .5, .54], 'lcs-2026': [0, .5, .58, .62], 'lck-2026': [0, .62, .72, .86] };
const core = (ink, panel, paper, muted, blue, red, accent) => ({ ink, panel, paper, muted, blue, red, accent });
const note = '依据公开转播画面的版式与配色自行绘制，不含赛事标志和素材，与主办方无关。';
export const TOURNAMENT_PACKS = [
  { id: 'lpl-2026', name: 'LPL 2026 风格', description: `纯黑底板、斜切宽体队名、靛蓝 BP 牌与薄荷绿点缀。${note}`, core: core('#08090b', '#17191e', '#ffffff', '#a1a6af', '#19c3e6', '#f5384c', '#3fe0c5') },
  { id: 'worlds-2026', name: '全球总决赛 2026 风格', description: `纯黑底板、队色超粗窄体队名与电光蓝拱门。${note}`, core: core('#050507', '#15161c', '#ffffff', '#a3a6b3', '#3d86ff', '#ff3350', '#5b6bff') },
  { id: 'worlds-2024', name: '全球总决赛 2024 风格', description: `烟灰底板、白色大队名、宽幅英雄图叠显补刀与蓝洋红数字。${note}`, core: core('#0d1115', '#1b2129', '#ffffff', '#a6b2bd', '#3fa7ff', '#f0437b', '#d9b877') },
  { id: 'msi-2025', name: 'MSI 2025 风格', description: `近黑底板、撕裂红纹、超宽标题与方括号等宽标注。${note}`, core: core('#0a0809', '#1d1315', '#ffffff', '#b3a6a5', '#45a2ff', '#ff4a4a', '#ff2f22') },
  { id: 'first-stand-2026', name: '全球先锋赛 2026 风格', description: `橙、深梅紫与米白三色、锐角碎片与头像居中的计分板。${note}`, core: core('#22051a', '#3b0a28', '#fff6ea', '#d3b1c0', '#5cbcff', '#ff4f5e', '#ff6a2b') },
  { id: 'lck-2026', name: 'LCK 2026 风格', description: `紫到靛蓝的平滑底板、超宽粗体、头像居中的计分板。${note}`, core: core('#170c48', '#2b1786', '#ffffff', '#c9bff2', '#7cc4ff', '#ff86aa', '#ff7fdc') },
  { id: 'kespa-2026', name: 'KeSPA 杯 2026 风格', description: `白与淡紫的浅色底板、藏蓝文字、头像居中的计分板。${note}`, core: core('#f6f6fe', '#e2e3fb', '#12184a', '#525885', '#2456d4', '#cf2a4c', '#6a60d8') },
  { id: 'ewc-2025', name: 'EWC 2025 风格', description: `炭灰底板、白色斜切队牌、平行四边形英雄卡与金色边线。${note}`, core: core('#232427', '#35373b', '#ffffff', '#b4b7bc', '#86bdf0', '#ff5d58', '#d8b35a') },
  { id: 'lec-2026', name: 'LEC 2026 风格', description: `黑色底板、青绿对橙红的双方配色与尖刺图形。${note}`, core: core('#060908', '#111a18', '#ffffff', '#a3b3ae', '#00e0a8', '#ff7038', '#00e0a8') },
  { id: 'lcs-2026', name: 'LCS 2026 风格', description: `钴蓝与白色切面、方正科技字体与三角网格。${note}`, core: core('#071336', '#0f3196', '#ffffff', '#b9c9ee', '#56bdff', '#ff6675', '#35d0ff') },
];

export async function buildPack(definition) {
  const files = {}, hashes = {}, assets = {}, scenes = {}, full = ['standby', 'lineup', 'schedule', 'postgame'];
  for (const scene of STYLE_SCENES) {
    const index = full.indexOf(scene); let background = null;
    if (index >= 0) {
      background = `${scene}-bg`; const file = `assets/${background}.png`;
      files[file] = await sharp(Buffer.from(svg(art[definition.id](definition.core, index) + (index ? quiet(definition.core.ink, (QUIET[definition.id] ?? [0, .62, .72, .76])[index]) : '')))).removeAlpha().png().toBuffer();
      // The importer re-encodes every picture; do the same so an exported ZIP keeps this revision.
      files[file] = await sharp(files[file]).rotate().png().toBuffer();
      hashes[file] = digest(files[file]); assets[background] = file;
    }
    scenes[scene] = { background, frame: null, textures: {} };
  }
  const manifest = validateStyleManifest({ format: 'riftcast-style-pack', schemaVersion: 1, id: definition.id, name: definition.name, version: '1.0.0', author: 'GUANLAN', description: definition.description,
    canvas: { width: 1920, height: 1080 }, palette: palette(definition.core), fonts: { body: 'default', display: 'default' }, look: definition.id,
    textures: Object.fromEntries(STYLE_SURFACES.map(key => [key, null])), scenes, assets });
  const ordered = Object.fromEntries(Object.values(manifest.assets).map(file => [file, hashes[file]]));
  return { manifest, hashes: ordered, revision: digest(JSON.stringify({ manifest, hashes: ordered })), files };
}

async function main() {
  const check = process.argv.includes('--check'), entries = [], packs = [];
  for (const definition of TOURNAMENT_PACKS) {
    const pack = await buildPack(definition), { manifest, hashes, revision, files } = pack; packs.push(pack);
    const archive = writeStyleZip({ 'manifest.json': Buffer.from(JSON.stringify(manifest, null, 2)), ...files });
    entries.push({ manifest, revision, hashes, archiveName: `GUANLAN_${manifest.id}_v${manifest.version}.riftstyle.zip`, archiveSha256: digest(archive) });
  }
  const next = JSON.stringify({ schemaVersion: 1, defaultId: TOURNAMENT_PACKS[0].id, entries }, null, 2) + '\n';
  if (check) { if (next !== await readFile(catalogPath, 'utf8')) throw new Error('Style catalog is out of date. Run this script without --check.'); }
  else {
    // The directory holds generated packs only.
    for (const name of await readdir(artPath).catch(() => [])) await rm(path.join(artPath, name), { recursive: true, force: true });
    for (const { manifest, revision, files } of packs) for (const [file, bytes] of Object.entries(files)) { const output = path.join(artPath, manifest.id, revision, file); await mkdir(path.dirname(output), { recursive: true }); await writeFile(output, bytes); }
    await writeFile(catalogPath, next);
  }
  console.log(JSON.stringify(entries.map(entry => [entry.manifest.id, entry.revision])));
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
