// Deterministic artwork for the four broadcast packs. Every shape is authored here;
// no league, publisher or tournament artwork is used.
// usage: node --import tsx scripts/generate-broadcast-packs.mjs [--check]
import path from 'node:path';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { STYLE_SCENES, STYLE_SURFACES } from '../shared/style-packs.ts';
import { validateStyleManifest } from '../server/style-packs.ts';
import { writeStyleZip } from '../server/style-pack-zip.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const catalogPath = path.join(root, 'shared/style-pack-catalog.json');
const digest = value => createHash('sha256').update(value).digest('hex');
const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
const mix = (a, b, t) => '#' + rgb(a).map((v, i) => Math.round(v + (rgb(b)[i] - v) * t).toString(16).padStart(2, '0')).join('');

/** All 128 v1 keys follow eight core colours, so no graphic falls back to another pack. */
function palette(core, template) {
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
    // Line-up and report pages were light in the older packs. These are dark throughout.
    c17191e: paper, cf4f0e3: ink, cfaf9f5: mix(ink, panel, .4), c65665f: muted, c141414: paper, c20278c: blue, cb3a457: red,
    c090909: panel, c22298b: mix(ink, blue, .2), cb5ab76: mix(ink, red, .2), cffffff60: paper + '30', cb8a263: accent, c363735: muted, c66685e: muted,
    c191d27: paper, c24278d: blue, cb6a459: red, c62625c: muted, c5b5c56: muted, c333: paper, cd9d8d4: tint, c999: tint, caaa: tint,
    c555: muted, c45484a: muted, c192735: panel, ceae9e3: tint, c222: paper };
}

const svg = body => `<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080">${body}</svg>`;
const glow = (id, x, y, r, colour, opacity) => `<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${x}" cy="${y}" r="${r}"><stop offset="0" stop-color="${colour}" stop-opacity="${opacity}"/><stop offset="1" stop-color="${colour}" stop-opacity="0"/></radialGradient>`;
const full = fill => `<rect width="1920" height="1080" fill="${fill}"/>`;
/** Small repeatable generator; the seed is the scene index. */
const random = seed => () => { seed = seed * 16807 % 2147483647; return seed / 2147483647; };

const art = {
  // Nested gold chevrons rise to one peak; their planes catch light on one side.
  summit({ ink, panel, accent, blue }, scene) {
    const x = [1240, 960, 1420, 960][scene], top = [150, -260, 60, -300][scene];
    const plane = (step, i) => { const y = top + step, run = 1500, fall = run * .92;
      return `<path d="M${x} ${y}L${x - run} ${y + fall}v${230}L${x} ${y + 250}z" fill="${mix(panel, blue, .16)}" opacity="${(.34 - i * .045).toFixed(3)}"/><path d="M${x} ${y}L${x + run} ${y + fall}v${230}L${x} ${y + 250}z" fill="${mix(ink, panel, .55)}" opacity="${(.8 - i * .08).toFixed(3)}"/>
        <path d="M${x - run} ${y + fall}L${x} ${y}L${x + run} ${y + fall}" fill="none" stroke="url(#g)" stroke-width="${i ? 1.5 : 3}" opacity="${(i ? .32 - i * .05 : .7).toFixed(3)}"/>`; };
    return `<defs>${glow('a', x, top + 240, 1150, mix(panel, blue, .22), .9)}${glow('b', x, top + 60, 520, accent, .15)}<linearGradient id="g" gradientUnits="userSpaceOnUse" x1="${x - 900}" x2="${x + 900}"><stop stop-color="${accent}" stop-opacity="0"/><stop offset=".5" stop-color="${mix(accent, '#ffffff', .25)}"/><stop offset="1" stop-color="${accent}" stop-opacity="0"/></linearGradient><linearGradient id="v" x2="0" y2="1"><stop stop-color="${ink}" stop-opacity="0"/><stop offset="1" stop-color="${ink}"/></linearGradient></defs>
      ${full(ink)}${full('url(#a)')}${[0, 280, 560, 840, 1120].map(plane).join('')}${full('url(#b)')}<rect y="620" width="1920" height="460" fill="url(#v)"/>`;
  },
  // Slashes cross the frame at one fixed angle.
  crimson({ ink, panel, accent }, scene) {
    const x = [1180, 60, 1400, 260][scene], slash = (left, width, fill, opacity) => `<path d="M${left} 1080L${left + 620} 0h${width}l-620 1080z" fill="${fill}" opacity="${opacity}"/>`;
    return `<defs>${glow('a', x + 420, 420, 1100, accent, .2)}<linearGradient id="r" x2="0" y2="1"><stop stop-color="${accent}"/><stop offset="1" stop-color="${accent}" stop-opacity="0"/></linearGradient>
      <pattern id="d" width="14" height="14" patternUnits="userSpaceOnUse"><path d="M0 14L8 0" stroke="#fff" stroke-opacity=".045"/></pattern></defs>
      ${full(ink)}${full('url(#a)')}${slash(x - 260, 420, mix(ink, panel, .8), .9)}${slash(x + 210, 150, 'url(#r)', .5)}${slash(x + 392, 14, accent, .9)}${slash(x + 440, 300, mix(ink, panel, .55), .9)}${slash(x + 770, 5, accent, .5)}
      ${full('url(#d)')}<path d="M0 1080h1920v-10H${x + 240}l-14 -8H0z" fill="${accent}" opacity=".85"/>`;
  },
  // Broad light bands over a fine dotted field.
  polar({ ink, panel, blue, red, accent }, scene) {
    const y = [330, 760, 250, 820][scene], wave = (offset, bend) => `M-80 ${y + offset}C420 ${y + offset - bend} 760 ${y + offset + bend} 1180 ${y + offset - bend * .3}S1760 ${y + offset - bend} 2000 ${y + offset + bend * .4}`;
    return `<defs>${glow('a', 420, y, 900, blue, .16)}${glow('b', 1560, y + 80, 900, red, .16)}${glow('c', 960, 540, 1200, panel, .9)}<linearGradient id="w"><stop stop-color="${blue}"/><stop offset=".5" stop-color="${accent}"/><stop offset="1" stop-color="${red}"/></linearGradient>
      <filter id="s" x="-20%" y="-60%" width="140%" height="220%"><feGaussianBlur stdDeviation="46"/></filter><pattern id="d" width="24" height="24" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r="1" fill="#fff" fill-opacity=".07"/></pattern></defs>
      ${full(ink)}${full('url(#c)')}${full('url(#a)')}${full('url(#b)')}<path d="${wave(0, 210)}" fill="none" stroke="url(#w)" stroke-width="130" opacity=".34" filter="url(#s)"/>${full('url(#d)')}
      ${Array.from({ length: 7 }, (_, i) => `<path d="${wave((i - 3) * 17, 210 - i * 9)}" fill="none" stroke="url(#w)" stroke-width="${i === 3 ? 2.5 : 1}" opacity="${i === 3 ? .8 : .22}"/>`).join('')}`;
  },
  // Dark cut stone: broad facets, one soft sweep of light, no hue.
  obsidian({ ink, panel, paper }, scene) {
    const next = random(4021 + scene * 53), columns = 7, rows = 4, points = [];
    for (let y = 0; y <= rows; y++) for (let x = 0; x <= columns; x++) points.push([Math.round((x + (x && x < columns ? (next() - .5) * .72 : 0)) * 1920 / columns), Math.round((y + (y && y < rows ? (next() - .5) * .72 : 0)) * 1080 / rows)]);
    const at = (x, y) => points[y * (columns + 1) + x], cells = [];
    for (let y = 0; y < rows; y++) for (let x = 0; x < columns; x++) for (const shape of next() < .5 ? [[at(x, y), at(x + 1, y), at(x, y + 1)], [at(x + 1, y), at(x + 1, y + 1), at(x, y + 1)]] : [[at(x, y), at(x + 1, y), at(x + 1, y + 1)], [at(x, y), at(x + 1, y + 1), at(x, y + 1)]])
      cells.push(`<path d="M${shape.map(p => p.join(' ')).join('L')}Z" fill="${mix(ink, panel, next() * .8)}" stroke="${paper}" stroke-opacity=".035"/>`);
    const x = [1180, 260, 1420, 120][scene];
    return `<defs>${glow('a', x + 300, 120, 1000, paper, .08)}<linearGradient id="e" x1="0" x2="1"><stop stop-color="${paper}" stop-opacity="0"/><stop offset=".5" stop-color="${paper}" stop-opacity=".09"/><stop offset="1" stop-color="${paper}" stop-opacity="0"/></linearGradient></defs>
      ${full(ink)}${cells.join('')}${full('url(#a)')}<path d="M${x} 0h420L${x + 40} 1080h-420z" fill="url(#e)"/><rect y="1077" width="1920" height="3" fill="${paper}" opacity=".5"/>`;
  },
};

const core = (ink, panel, paper, muted, blue, red, accent) => ({ ink, panel, paper, muted, blue, red, accent });
export const BROADCAST_PACKS = [
  { id: 'summit', name: '巅峰', trim: 'rule', description: '深海军蓝配香槟金细线，沉稳清晰，适合正式联赛与杯赛', core: core('#070d18', '#13213a', '#f5f1e6', '#97a6bd', '#3fa9ff', '#ff5560', '#d9b46a') },
  { id: 'crimson', name: '赤锋', trim: 'chamfer', description: '炭黑底配正红斜切线条，对比强烈，适合淘汰赛与焦点战', core: core('#0b0b0e', '#26181c', '#ffffff', '#ada5aa', '#4bb3ff', '#ff4650', '#ff2f3f') },
  { id: 'polar', name: '极夜', trim: 'bar', description: '靛紫底配青与品红光效，张力十足，适合夜场与娱乐赛事', core: core('#0a0820', '#1d1850', '#f1f4ff', '#a3a4d6', '#2fe0ff', '#ff4fa3', '#8b6bff') },
  { id: 'obsidian', name: '曜石', trim: 'rule', description: '石墨黑白极简底板，只保留双方队色，干扰最少、通用性强', core: core('#0b0c0e', '#1f2226', '#f6f7f8', '#a0a5ab', '#4aa8ff', '#ff5a5f', '#e9ecef') },
];

export async function buildPack(definition, template) {
  const files = {}, hashes = {}, assets = {}, scenes = {}, full = ['standby', 'lineup', 'schedule', 'postgame'];
  for (const scene of STYLE_SCENES) {
    const index = full.indexOf(scene); let background = null;
    if (index >= 0) {
      background = `${scene}-bg`; const file = `assets/${background}.png`;
      files[file] = await sharp(Buffer.from(svg(art[definition.id](definition.core, index)))).removeAlpha().png().toBuffer();
      // The importer re-encodes every picture; do the same so an exported ZIP keeps this revision.
      files[file] = await sharp(files[file]).rotate().png().toBuffer();
      hashes[file] = digest(files[file]); assets[background] = file;
    }
    scenes[scene] = { background, frame: null, textures: {} };
  }
  const manifest = validateStyleManifest({ format: 'riftcast-style-pack', schemaVersion: 1, id: definition.id, name: definition.name, version: '1.0.0', author: 'GUANLAN', description: definition.description,
    canvas: { width: 1920, height: 1080 }, palette: palette(definition.core, template), fonts: { body: 'default', display: 'default' }, trim: definition.trim,
    textures: Object.fromEntries(STYLE_SURFACES.map(key => [key, null])), scenes, assets });
  const ordered = Object.fromEntries(Object.values(manifest.assets).map(file => [file, hashes[file]]));
  return { manifest, hashes: ordered, revision: digest(JSON.stringify({ manifest, hashes: ordered })), files };
}

async function main() {
  const check = process.argv.includes('--check'), catalog = JSON.parse(await readFile(catalogPath, 'utf8'));
  const own = new Set(BROADCAST_PACKS.map(pack => pack.id)), older = catalog.entries.filter(entry => !own.has(entry.manifest.id));
  const template = older.find(entry => entry.manifest.id === 'regalia').manifest.palette, entries = [];
  for (const definition of BROADCAST_PACKS) {
    const { manifest, hashes, revision, files } = await buildPack(definition, template);
    const archive = writeStyleZip({ 'manifest.json': Buffer.from(JSON.stringify(manifest, null, 2)), ...files });
    entries.push({ manifest, revision, hashes, archiveName: `GUANLAN_${manifest.id[0].toUpperCase()}${manifest.id.slice(1)}_v${manifest.version}.riftstyle.zip`, archiveSha256: digest(archive) });
    if (check) continue;
    const target = path.join(root, 'public/style-packs', manifest.id);
    await rm(target, { recursive: true, force: true });
    for (const [file, bytes] of Object.entries(files)) { const output = path.join(target, revision, file); await mkdir(path.dirname(output), { recursive: true }); await writeFile(output, bytes); }
  }
  const next = JSON.stringify({ ...catalog, defaultId: 'summit', entries: [...entries, ...older] }, null, 2) + '\n';
  if (check) { if (next !== await readFile(catalogPath, 'utf8')) throw new Error('Style catalog is out of date. Run this script without --check.'); }
  else await writeFile(catalogPath, next);
  console.log(JSON.stringify(entries.map(entry => [entry.manifest.id, entry.revision])));
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
