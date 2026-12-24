import type { BroadcastState, Side } from './types';

/** Remote collaboration protocol. Everything a remote browser can see or send is declared here. */
export const REMOTE_PROTOCOL = 1;
export const REMOTE_MAX_ONLINE = 8;
export const REMOTE_MAX_AIR = 4;
export const REMOTE_MAX_LINKS = 24;

export type RemoteKind = 'commentator' | 'director';
/**
 * voice   can be heard by the other people in the call
 * air     the voice is also mixed into the programme (needs voice)
 * preview choose the pending scene and prepare overlay content
 * ticker  edit the pending ticker only
 * match   edit match titles, scores and draft
 * replay  save, prepare and edit clips, marks and the rundown
 * take    put pending content on air, play a clip, return to the game
 * mix     mute and level the programme audio buses
 */
export type RemoteCapability = 'voice' | 'air' | 'preview' | 'ticker' | 'match' | 'replay' | 'take' | 'mix';
export type RemotePreset = 'commentator' | 'data' | 'subtitle' | 'replay' | 'director';

export const remoteCapabilities: Record<RemoteCapability, { label: string; detail: string }> = {
  voice: { label: '参与通话', detail: '其他人能听到此人说话' },
  air: { label: '声音进节目', detail: '此人的声音会播出，并在混音台占一路' },
  preview: { label: '准备预监', detail: '选择待播场景，修改待播包装内容' },
  ticker: { label: '编辑字幕', detail: '修改待播滚动字幕' },
  match: { label: '编辑赛事资料', detail: '修改比赛标题、比分和 BP 资料' },
  replay: { label: '制作回放', detail: '保存、预监和剪辑片段，编辑标记与播单' },
  take: { label: '切换节目', detail: '把待播内容切入节目，播放片段或返回比赛' },
  mix: { label: '调节混音', detail: '调节节目各路声音的音量与静音' },
};
export const remotePresets: Record<RemotePreset, { label: string; kind: RemoteKind; capabilities: RemoteCapability[] }> = {
  commentator: { label: '解说', kind: 'commentator', capabilities: ['voice', 'air'] },
  data: { label: '资料', kind: 'director', capabilities: ['voice', 'preview', 'match'] },
  subtitle: { label: '字幕', kind: 'director', capabilities: ['voice', 'ticker'] },
  replay: { label: '回放', kind: 'director', capabilities: ['voice', 'replay'] },
  director: { label: '副导播', kind: 'director', capabilities: ['voice', 'preview', 'ticker', 'match', 'replay', 'take', 'mix'] },
};

export type RemoteMediaState = 'idle' | 'connecting' | 'connected' | 'failed';
export interface RemotePeerMedia {
  state: RemoteMediaState;
  /** direct: peer to peer. relay: through the user's own media relay. */
  path?: 'direct' | 'relay';
  rttMs?: number;
  lossPercent?: number;
  videoKbps?: number;
  /** Measured capture-to-display delay reported by the remote browser. */
  delayMs?: number;
  /** 0–1 voice level, refreshed about five times a second while speaking. */
  level?: number;
}
export interface RemotePerson {
  id: string;
  name: string;
  kind: RemoteKind;
  /** The operator at the main workstation is listed with id "host". */
  onAir: boolean;
  /** Nothing is heard from this person, whoever muted the microphone. */
  micMuted: boolean;
  /** Muted by the main workstation; only the main workstation can undo it. */
  blocked?: boolean;
  media: RemotePeerMedia;
}

/** One invitation. The plain link exists only while the process that created it is running. */
export interface RemoteLink {
  id: string;
  name: string;
  kind: RemoteKind;
  preset: RemotePreset;
  capabilities: RemoteCapability[];
  /** Mixer slot 1–4. Present exactly when the link has the "air" capability. */
  slot?: number;
  createdAt: string;
  boundAt?: string;
  lastSeenAt?: string;
  online: boolean;
  url?: string;
  micMuted?: boolean;
  blocked?: boolean;
  media?: RemotePeerMedia;
}

export type RemoteRelayRole = 'entry' | 'turn';
export interface RemoteRelayStatus {
  id: string;
  name: string;
  roles: RemoteRelayRole[];
  /** Host names only; keys are never returned. */
  entryHost?: string;
  turnHost?: string;
  turnAddress?: string;
  /** taken: another workstation connected with the same code; this one waits for the operator instead of fighting back. */
  entry?: 'offline' | 'connecting' | 'online' | 'rejected' | 'taken';
  turn?: 'unknown' | 'reachable' | 'unreachable';
  detail?: string;
  checkedAt?: string;
}
export type RemoteReturnSource = 'program' | 'game';
export type RemoteReturnQuality = '720p' | '480p' | 'off';
export interface RemoteSettings {
  returnSource: RemoteReturnSource;
  returnQuality: RemoteReturnQuality;
  /** Send the main workstation's game sound to the remote ends. */
  gameAudio: boolean;
  /** Device ids are the call engine's own ids, taken from RemoteEngineReport.devices. '' = off. */
  talkbackDevice: string;
  monitorDevice: string;
  monitorGame: boolean;
  /** Delay of the whole programme in ms, 0–500. 0 leaves OBS untouched. */
  programDelayMs: number;
}
export const defaultRemoteSettings = (): RemoteSettings => ({ returnSource: 'program', returnQuality: '720p', gameAudio: true, talkbackDevice: '', monitorDevice: '', monitorGame: false, programDelayMs: 0 });

export interface RemoteDevice { id: string; label: string; kind: 'input' | 'output'; isDefault: boolean }
export interface RemoteEngineReport {
  /** window: OBS or game window capture. snapshot: low frame-rate pictures from OBS. */
  capture: { state: 'idle' | 'starting' | 'running' | 'failed'; mode?: 'window' | 'snapshot'; gameAudio: boolean; detail?: string };
  devices: RemoteDevice[];
  peers: Record<string, RemotePeerMedia>;
  slots: Record<string, 'idle' | 'connecting' | 'connected'>;
  relayTests?: Record<string, { status: 'running' | 'ok' | 'failed'; detail: string; at: string }>;
}
export interface RemoteSnapshot {
  enabled: boolean;
  status: 'off' | 'starting' | 'online' | 'degraded' | 'offline';
  detail?: string;
  relays: RemoteRelayStatus[];
  links: RemoteLink[];
  settings: RemoteSettings;
  engine: { connected: boolean; report?: RemoteEngineReport };
  activity: { id: string; at: string; name: string; text: string; ok: boolean }[];
}

/* ---------- main workstation <-> call engine window (loopback only) ---------- */
export type SignalData = { description?: { type: string; sdp?: string }; candidate?: Record<string, unknown> | null; restart?: boolean };
export interface RemoteEnginePeer { id: string; name: string; voice: boolean; air: boolean; slot?: number; micMuted: boolean; video: boolean }
export type ToEngine =
  | { type: 'config'; settings: RemoteSettings; ice: RemoteIceServer[]; peers: RemoteEnginePeer[]; slots: number[] }
  | { type: 'signal'; peer: string; data: SignalData }
  | { type: 'slot-signal'; slot: number; data: SignalData }
  /** The OBS audio page of a slot has (re)loaded and needs a new offer. */
  | { type: 'slot-ready'; slot: number }
  | { type: 'test-relay'; relay: string; ice: RemoteIceServer[] };
export type FromEngine =
  | { type: 'signal'; peer: string; data: SignalData }
  | { type: 'slot-signal'; slot: number; data: SignalData }
  | { type: 'report'; report: RemoteEngineReport };
/** The OBS browser source page of one commentator slot. */
export type ToSlot = { type: 'signal'; data: SignalData };
export type FromSlot = { type: 'signal'; data: SignalData };

/* ---------- remote browser <-> gateway ---------- */
export interface RemoteIceServer { urls: string[]; username?: string; credential?: string }
export type RemoteErrorCode =
  | 'bad-link' | 'revoked' | 'bound-elsewhere' | 'full' | 'replaced' | 'busy' | 'too-many-attempts'
  | 'forbidden' | 'conflict' | 'invalid' | 'failed' | 'version' | 'stopped';
export type FromRemote =
  /** First message. token: the part after "#". device: returned by an earlier "welcome", if any.
      session: random per page load; the same session gets its place in the call back after a dropped link. */
  | { type: 'hello'; protocol: number; token: string; session: string; device?: string }
  /** Leaves at once instead of keeping the place for a returning connection. */
  | { type: 'leave' }
  | { type: 'signal'; data: SignalData }
  | { type: 'mic'; muted: boolean }
  | { type: 'video'; wanted: boolean }
  /** relayed: this end reaches the workstation through a relay, which the engine cannot always see. */
  | { type: 'stats'; delayMs?: number; relayed?: boolean }
  | { type: 'action'; id: string; version: number; action: Record<string, unknown> }
  | { type: 'control'; id: string; command: Record<string, unknown> }
  /** The browser lost a patch and needs a full copy. */
  | { type: 'resync' }
  | { type: 'ping'; t: number };
export type ToRemote =
  | { type: 'welcome'; protocol: number; assetKey: string; self: { id: string; name: string; kind: RemoteKind; preset: RemotePreset; capabilities: RemoteCapability[]; onAir: boolean }; device?: string; ice: RemoteIceServer[]; appVersion: string }
  /** Sent whenever the main workstation changes this person's rights. */
  | { type: 'capabilities'; capabilities: RemoteCapability[]; onAir: boolean }
  | { type: 'ice'; ice: RemoteIceServer[] }
  | { type: 'signal'; data: SignalData }
  | { type: 'people'; people: RemotePerson[] }
  | { type: 'state'; rev: number; view: RemoteView }
  | { type: 'patch'; rev: number; base: number; ops: PatchOp[] }
  | { type: 'result'; id: string; ok: boolean; code?: RemoteErrorCode; error?: string }
  /** What the main workstation is sending: call ready, programme picture, game sound. */
  | { type: 'engine'; ready: boolean; video: boolean; game: boolean }
  /** Followed by a close with the matching code from remoteCloseCodes. */
  | { type: 'bye'; code: RemoteErrorCode; error: string }
  | { type: 'pong'; t: number };
export const remoteCloseCodes: Record<RemoteErrorCode, number> = {
  'bad-link': 4001, revoked: 4002, 'bound-elsewhere': 4003, full: 4004, replaced: 4005, busy: 4006,
  'too-many-attempts': 4007, forbidden: 4008, conflict: 4009, invalid: 4010, failed: 4011, version: 4012, stopped: 4013,
};

/** [path, value] sets; [path] alone deletes. Arrays of a different length are replaced as a whole. */
export type PatchOp = [path: (string | number)[], value: unknown] | [path: (string | number)[]];

export interface RemoteMatchPlayer {
  id: string; name: string; team: Side; role: string; champion: string;
  level: number; kills: number | null; deaths: number | null; assists: number | null; cs: number | null; gold: number | null; alive: boolean;
}
/** Small, always-present summary. Commentators get only this. */
export interface RemoteSummary {
  title: string; subtitle: string; game: number; format: string; gameTime: number; paused: boolean;
  scene: { id: string; name: string };
  teams: Record<Side, { name: string; tag: string; color: string; logo: string; score: number; kills: number | null; towers: number | null; dragons: number | null; gold: number | null }>;
  players: RemoteMatchPlayer[];
  /** Whether the main workstation is sending to viewers. No addresses or keys. */
  live: { streaming: boolean; recording: boolean; obs: boolean };
}
export interface RemoteAudioBus { name: string; label: string; available: boolean; db?: number; muted?: boolean; peakDb?: number; slot?: number }
export interface RemoteView {
  summary: RemoteSummary;
  /** Directors only: the allow-listed part of the broadcast state, cast for the shared renderer. */
  state?: BroadcastState;
  /** Directors with "replay", "take" or "mix". */
  console?: { audio: RemoteAudioBus[]; bufferActive: boolean | null; playback: { id: string; remainingSeconds: number } | null };
}

/** Accepts capability lists from the main workstation; "air" always implies "voice". */
export function normalizeRemoteCapabilities(value: unknown): RemoteCapability[] {
  const all = Object.keys(remoteCapabilities) as RemoteCapability[];
  const wanted = new Set(Array.isArray(value) ? value.filter((v): v is RemoteCapability => all.includes(v as RemoteCapability)) : []);
  if (wanted.has('air')) wanted.add('voice');
  return all.filter(v => wanted.has(v));
}
