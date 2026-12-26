import type { BroadcastState, OverlaySettings } from './types';

// CN client build 16.24.848.5056 uses the public season label 26.24.
// Already-public labels must not gain another ten years.
export function publicPatch(input: unknown): string {
  if (typeof input !== 'string') return '';
  const match = /^(?:cn-)?(1[5-9]|2\d)\.(\d{1,2})(?:\.\d+){0,2}$/.exec(input.trim());
  if (!match || Number(match[2]) < 1) return '';
  const major = Number(match[1]);
  return `${major < 20 ? major + 10 : major}.${Number(match[2])}`;
}

export function followsGame(overlay: OverlaySettings): boolean {
  // Pre-automation workspaces saved the sample label in both preview and program.
  return overlay.autoPatch ?? (overlay.patchVersion == null || overlay.patchVersion === '26.18');
}

export function detectedPatch(state: BroadcastState): string {
  const observer = state.observerTelemetry;
  return (observer?.status === 'connected' && publicPatch(observer.profile))
    || publicPatch(state.gamePatch) || publicPatch(state.production?.versions.game);
}

export function displayPatch(state: BroadcastState): string {
  return followsGame(state.overlay) ? detectedPatch(state) : state.overlay.patchVersion ?? '';
}
