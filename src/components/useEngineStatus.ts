import { useSyncExternalStore } from 'react';
import type { ObsEngineStatus } from './EmbeddedObs';
import { api } from '../lib';

/** One poll of the engine shared by every always-visible bar. */
let status: ObsEngineStatus | null = null, timer: ReturnType<typeof setInterval> | undefined, fetching = false;
const listeners = new Set<() => void>();
const publish = (next: ObsEngineStatus | null) => { status = next; listeners.forEach(listener => listener()); };
export async function refreshEngineStatus() {
  if (document.hidden || fetching) return;
  fetching = true;
  try { publish(await api<ObsEngineStatus>('/api/obs/engine')); } catch { publish(null); } finally { fetching = false; }
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) { void refreshEngineStatus(); timer = setInterval(() => void refreshEngineStatus(), 3000); }
  return () => { listeners.delete(listener); if (!listeners.size) clearInterval(timer); };
}
export const useEngineStatus = () => useSyncExternalStore(subscribe, () => status);
