import { useSyncExternalStore } from 'react';
import type { RemoteSnapshot } from '../../shared/remote';

/** One live copy of the remote collaboration state for the header, the settings page and the mixer. */
let snapshot: RemoteSnapshot | undefined, started = false, attempt = 0, engineAsked = 0;
const listeners = new Set<() => void>();
export function publishRemote(next: RemoteSnapshot) {
  snapshot = next; for (const listener of listeners) listener();
  // The service normally tells the desktop shell itself. A service started elsewhere cannot, so ask from here.
  if (next.enabled && !next.engine.connected) { engineAsked ||= Date.now(); if (Date.now() - engineAsked > 4000) { engineAsked = Date.now(); void window.riftcastDesktop?.remoteEngine?.().catch(() => {}); } }
  else engineAsked = 0;
}
function connect() {
  const url = new URL('/ws/remote-host', location.href); url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'; url.hash = '';
  const socket = new WebSocket(url);
  socket.onopen = () => { attempt = 0; };
  socket.onmessage = event => { const message = JSON.parse(event.data as string); if (message.type === 'snapshot') publishRemote(message.snapshot); };
  socket.onclose = () => { setTimeout(connect, Math.min(15000, 1000 * 2 ** attempt++)); };
}
function subscribe(listener: () => void) {
  // Managed at the main workstation only; a LAN seat has nothing to connect to.
  if (!started && ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) { started = true; connect(); }
  listeners.add(listener); return () => { listeners.delete(listener); };
}
export const useRemoteHost = () => useSyncExternalStore(subscribe, () => snapshot);
export const isOnAir = (link: { online: boolean; capabilities: string[] }) => link.online && link.capabilities.includes('air');
/** Notes that need no action right now must not look like a fault. */
export function remoteHealth(remote: RemoteSnapshot): { tone: 'gray' | 'green' | 'amber' | 'rose'; label: string; detail: string } {
  const online = remote.links.filter(link => link.online).length, people = online ? `远端 ${online} 人` : '远端就绪';
  if (remote.status === 'starting') return { tone: 'gray', label: '远端连接中', detail: '正在连接网页入口' };
  if (remote.status === 'offline' && remote.relays.some(relay => relay.entry === 'taken')) return { tone: 'rose', label: '已被另一台接管', detail: '另一台主控端正在使用这个入口。要由这台接管，请先停止再启动' };
  if (remote.status === 'offline') return { tone: 'rose', label: '远端异常', detail: '入口已断开，正在重连。在线通话不受影响，暂时不能加入新的人' };
  if (remote.status === 'degraded' && !remote.engine.connected) return { tone: 'rose', label: '远端异常', detail: '通话引擎未启动，正在重试' };
  if (!remote.relays.some(relay => relay.roles.includes('turn') && relay.turn !== 'unreachable')) return { tone: 'amber', label: people, detail: remote.relays.some(relay => relay.roles.includes('turn')) ? '媒体中转无法到达，部分网络下可能听不到声音' : '没有媒体中转，部分网络下可能听不到声音' };
  return { tone: remote.status === 'degraded' ? 'amber' : 'green', label: people, detail: remote.detail || (online ? `已启动，${online} 人在线` : '已启动，还没有人在线') };
}
