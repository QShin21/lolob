import type { FromRemote, RemoteEngineReport, RemotePeerMedia, SignalData } from '../shared/remote';
import { record, str } from './state';

export function requireValid(value: unknown): asserts value {
  if (!value) throw new Error('invalid');
}
const only = (o: Record<string, unknown>, keys: string) => requireValid(Object.keys(o).every(k => keys.split(' ').includes(k)));

export function message(text: string, max = 65536) {
  requireValid(typeof text === 'string' && Buffer.byteLength(text) <= max);
  const value = record(JSON.parse(text));
  function inspect(item: unknown, depth: number) {
    requireValid(depth <= 10);
    if (typeof item === 'number') requireValid(Number.isFinite(item));
    if (!item || typeof item !== 'object') return;
    requireValid(Object.keys(item).length <= 128);
    for (const [key, v] of Object.entries(item)) {
      requireValid(key.length <= 128 && !['__proto__', 'constructor', 'prototype'].includes(key));
      inspect(v, depth + 1);
    }
  }
  inspect(value, 0);
  return value;
}

export function signal(value: unknown): SignalData {
  const d = record(value);
  only(d, 'description candidate restart');
  requireValid(Object.keys(d).length && Buffer.byteLength(JSON.stringify(d)) <= 32768);
  if (d.description !== undefined) {
    const s = record(d.description);
    only(s, 'type sdp');
    requireValid(['offer','answer','pranswer','rollback'].includes(str(s.type, 15)));
    if (s.sdp !== undefined) str(s.sdp, 32768);
  }
  if (d.candidate != null) {
    const c = record(d.candidate);
    only(c, 'candidate sdpMid sdpMLineIndex usernameFragment');
    str(c.candidate, 4096);
    if (c.sdpMid != null) str(c.sdpMid, 256);
    if (c.usernameFragment != null) str(c.usernameFragment, 256);
    if (c.sdpMLineIndex != null) requireValid(Number.isInteger(c.sdpMLineIndex) && Number(c.sdpMLineIndex) >= 0 && Number(c.sdpMLineIndex) <= 65535);
  }
  if (d.restart !== undefined) requireValid(typeof d.restart === 'boolean');
  return d;
}

export function fromRemote(text: string): FromRemote {
  const m = message(text);
  switch (m.type) {
    case 'hello':
      only(m, 'type protocol token device session');
      requireValid(typeof m.session === 'string' && /^[\w-]{8,64}$/.test(m.session));
      requireValid(Number.isSafeInteger(m.protocol)); str(m.token, 128);
      if (m.device !== undefined) str(m.device, 128);
      break;
    case 'action': case 'control':
      requireValid(str(m.id, 100).trim());
      if (m.type === 'action') {
        only(m, 'type id version action'); requireValid(Number.isSafeInteger(m.version)); str(record(m.action).type, 64);
      } else { only(m, 'type id command'); str(record(m.command).action, 64); }
      break;
    case 'signal': only(m, 'type data'); requireValid(Buffer.byteLength(text) <= 32768); signal(m.data); break;
    case 'mic': only(m, 'type muted'); requireValid(typeof m.muted === 'boolean'); break;
    case 'video': only(m, 'type wanted'); requireValid(typeof m.wanted === 'boolean'); break;
    case 'stats': only(m, 'type delayMs relayed'); requireValid(m.relayed === undefined || typeof m.relayed === 'boolean'); if (m.delayMs !== undefined) range(m.delayMs, 600000); break;
    case 'leave': case 'resync': only(m, 'type'); break;
    case 'ping': only(m, 'type t'); requireValid(typeof m.t === 'number'); break;
    default: throw new Error('invalid');
  }
  return m as FromRemote;
}

function range(v: unknown, max: number) {
  requireValid(typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max);
  return v;
}
function choice<const T extends string>(v: unknown, choices: T[]): T {
  requireValid(choices.includes(v as T));
  return v as T;
}
function media(value: unknown): RemotePeerMedia {
  const p = record(value);
  const result: RemotePeerMedia = { state: choice(p.state, ['idle','connecting','connected','failed']) };
  if (p.path !== undefined) result.path = choice(p.path, ['direct','relay']);
  if (p.rttMs !== undefined) result.rttMs = range(p.rttMs, 600000);
  if (p.delayMs !== undefined) result.delayMs = range(p.delayMs, 600000);
  if (p.lossPercent !== undefined) result.lossPercent = range(p.lossPercent, 100);
  if (p.videoKbps !== undefined) result.videoKbps = range(p.videoKbps, 1000000);
  if (p.level !== undefined) result.level = range(p.level, 1);
  return result;
}
export function engineReport(value: unknown, peerIds: string[], relayIds: string[]): RemoteEngineReport {
  const r = record(value), c = record(r.capture);
  requireValid(typeof c.gameAudio === 'boolean' && Array.isArray(r.devices) && r.devices.length <= 128);
  const report: RemoteEngineReport = {
    capture: {
      state: choice(c.state, ['idle','starting','running','failed']), gameAudio: c.gameAudio,
      mode: c.mode === undefined ? undefined : choice(c.mode, ['window','snapshot']),
      detail: c.detail === undefined ? undefined : str(c.detail, 500),
    },
    devices: r.devices.map(raw => {
      const d = record(raw);
      requireValid(typeof d.isDefault === 'boolean');
      return { id: str(d.id, 512), label: str(d.label, 256), kind: choice(d.kind, ['input','output']), isDefault: d.isDefault };
    }),
    peers: {}, slots: {},
  };
  for (const [id, peer] of Object.entries(record(r.peers))) if (peerIds.includes(id)) report.peers[id] = media(peer);
  for (const [slot, state] of Object.entries(record(r.slots))) {
    requireValid(/^[1-4]$/.test(slot));
    report.slots[slot] = choice(state, ['idle','connecting','connected']);
  }
  if (r.relayTests !== undefined) {
    report.relayTests = {};
    for (const [id, raw] of Object.entries(record(r.relayTests))) if (relayIds.includes(id)) {
      const t = record(raw);
      report.relayTests[id] = { status: choice(t.status, ['running','ok','failed']), detail: str(t.detail, 500), at: str(t.at, 64) };
    }
  }
  return report;
}
