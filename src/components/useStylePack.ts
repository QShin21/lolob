import { mergeAppearance } from '../../shared/style-appearance';
import { createContext, useContext, useEffect, useState, type CSSProperties } from 'react';
import type { Scene } from '../../shared/types';
import { BUILTIN_RUNTIME_STYLE, builtinStyle, sameStyle, styleRef, STYLE_SURFACES } from '../../shared/style-packs';
import type { RuntimeStylePack, StylePackRef } from '../../shared/style-packs';
import './style-pack-position.css';
import './style-pack-semantic.css';

const ready = new Map<string, RuntimeStylePack>();
const pending = new Map<string, Promise<RuntimeStylePack>>();
const StylePackPreview = createContext<RuntimeStylePack | null>(null);
export const StylePackPreviewProvider = StylePackPreview.Provider;
const keyFor = (ref: StylePackRef) => `${ref.id}/${ref.revision}`;
const withTimeout = async (work: Promise<unknown>) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('贴图加载超时')), 15000); })]); }
  finally { if (timer) clearTimeout(timer); }
};
/** Downloads and checks an image without expanding it in memory. */
const imageReady = (url: string) => withTimeout(new Promise<void>((resolve, reject) => {
  const image = new Image(); image.onload = () => resolve(); image.onerror = () => reject(new Error('贴图加载失败')); image.src = url;
}));
const imageDecoded = (url: string) => { const image = new Image(); image.src = url; return withTimeout(image.decode()); };
type Scenes = readonly Scene[] | 'all';
function sceneImages(pack: RuntimeStylePack, scenes: Scenes): string[] {
  if (scenes === 'all') return Object.values(pack.assets);
  const ids = scenes.flatMap(scene => {
    const layout = scene.startsWith('custom:') ? undefined : pack.scenes[scene as keyof typeof pack.scenes];
    return [layout?.background, layout?.frame, ...Object.values({ ...pack.textures, ...layout?.textures })];
  });
  return [...new Set(ids)].flatMap(id => id && pack.assets[id] ? [pack.assets[id]] : []);
}
/**
 * Shared promise prevents every scene/monitor from downloading the same pack. A pack is usable only when all its
 * images are present; only those of the given scenes (on air and next) are decoded ahead of being drawn.
 * `all` also proves that every image decodes, before a pack is offered to the programme.
 */
export async function loadStylePack(value?: StylePackRef, scenes: Scenes = []): Promise<RuntimeStylePack> {
  const shared = await loadPack(value, scenes);
  await Promise.all(sceneImages(shared, scenes).map(imageDecoded));
  return shared;
}
async function loadPack(value: StylePackRef | undefined, scenes: Scenes): Promise<RuntimeStylePack> {
  const ref = styleRef(value);
  const key = keyFor(ref), cached = ready.get(key); if (cached) return cached;
  const loading = pending.get(key); if (loading) return loading;
  const request = (async () => {
    const response = await fetch(`/api/style-packs/${key}`, { signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error('风格包不可用，请重新导入');
    const pack = await response.json() as RuntimeStylePack;
    if (!sameStyle(pack, ref) || pack.schemaVersion !== 1 || pack.format !== 'riftcast-style-pack') throw new Error('风格包版本不匹配');
    // This URL boundary also prevents remote asset references even if a server response is damaged.
    for (const url of Object.values(pack.assets)) if (!url.startsWith(`/api/style-packs/${key}/assets/`) || !/^\/api\/style-packs\/[a-z][a-z0-9-]*\/[a-f0-9]{64}\/assets\/[a-z][a-z0-9-]*$/.test(url)) throw new Error('贴图地址无效');
    await Promise.all(Object.values(pack.assets).map(imageReady));
    await Promise.all(sceneImages(pack, scenes).map(imageDecoded));
    if (ready.size >= 8) ready.delete(ready.keys().next().value!);
    ready.set(key, pack); return pack;
  })();
  pending.set(key, request);
  try { return await request; } finally { pending.delete(key); }
}
export function useStylePack(value?: StylePackRef, scene?: Scene) {
  const preview = useContext(StylePackPreview);
  const ref = styleRef(value), key = keyFor(ref);
  const [loaded, setLoaded] = useState<RuntimeStylePack>(() => ready.get(key) ?? builtinStyle(ref) ?? BUILTIN_RUNTIME_STYLE);
  const [error, setError] = useState('');
  const [loadedKey, setLoadedKey] = useState(() => ready.has(key) ? key : '');
  useEffect(() => {
    let live = true; setError('');
    void loadStylePack(ref, scene ? [scene] : []).then(pack => { if (live) { setLoaded(pack); setLoadedKey(key); } }).catch(e => { if (live) setError(e instanceof Error ? e.message : '风格包加载失败'); });
    return () => { live = false; };
  }, [key, scene]);
  // Keep the complete previous style while all new images load; never display half a package.
  const pack = ready.get(key) ?? loaded;
  return preview ? { pack: preview, error: '', loading: false } : { pack, error, loading: !error && ((!ready.has(key) && loadedKey !== key) || !sameStyle(pack, ref)) };
}
const bodyFonts = { default: "'Bahnschrift', 'Segoe UI', 'Microsoft YaHei', sans-serif", modern: "'Segoe UI', 'Microsoft YaHei', sans-serif", serif: "Georgia, 'SimSun', serif" };
const displayFonts = { ...bodyFonts, default: "'Bahnschrift', 'Arial Narrow', 'Microsoft YaHei', sans-serif" };
export function stylePackAppearance(pack: RuntimeStylePack, scene: Scene, accent: string) {
  const layout = !scene.startsWith('custom:') ? pack.scenes[scene as keyof typeof pack.scenes] : undefined;
  const surfaces = { ...pack.textures, ...layout?.textures };
  const style: Record<string, string> = Object.fromEntries(Object.entries(pack.palette).map(([key, value]) => [`--art-${key}`, value]));
  style['--broadcast-accent'] = pack.palette.accent;
  style['--cast-font'] = bodyFonts[pack.fonts.body]; style['--cast-display'] = displayFonts[pack.fonts.display];
  const appearance = mergeAppearance(pack.appearance, layout?.appearance);
  const tokens: string[] = [];
  if (!scene.startsWith('custom:') && scene !== 'teamfight') for (const [target, props] of Object.entries(appearance)) {
    for (const [key, value] of Object.entries(props ?? {})) {
      if (key === 'text') continue;
      tokens.push(`${target}-${key}`);
      style[`--element-${target}-${key}`] = key === 'font' ? bodyFonts[value as keyof typeof bodyFonts] : key === 'x' || key === 'y' ? `${Number(value) / 19.2}cqw` : `${value}${key === 'fontSize' ? 'cqw' : key === 'letterSpacing' ? 'em' : ''}`;
    }
  }
  const image = (id: string | null | undefined) => id ? `url("${pack.assets[id]}")` : undefined;
  if (layout?.background) style['--pack-background'] = image(layout.background)!;
  for (const key of STYLE_SURFACES) if (surfaces[key]) style[`--pack-${key}`] = image(surfaces[key])!;
  return { elements: tokens.join(' '), style: style as CSSProperties, background: !!layout?.background, textures: STYLE_SURFACES.filter(s => surfaces[s]).join(' '), frame: layout?.frame ? pack.assets[layout.frame] : undefined };
}
