import type { FromEngine, RemoteDevice, RemoteEnginePeer, RemoteEngineReport, RemoteIceServer, RemotePeerMedia, RemoteSettings, SignalData, ToEngine } from '../../shared/remote';
import { defaultRemoteSettings } from '../../shared/remote';
import { LevelMeter, MEDIA_VOICE, pathOf, primeStream, SignalQueue, tuneOpus } from './rtc';

/**
 * The call engine. It runs in a hidden window of the main workstation and is the centre of the star:
 *   remote voice i ──┬─> mix for every other remote (never back to i)
 *                    ├─> programme slot i (a browser source in OBS), only with the "air" right
 *                    └─> the director's headset, when a device is chosen
 *   game sound and programme picture ──> every remote, on their own tracks
 */
declare global {
  interface Window {
    riftcastEngine?: { prepareCapture(source: 'program' | 'game'): Promise<{ ok: boolean; detail?: string }>; releaseCapture(): Promise<void> };
  }
}

const token = location.hash.slice(1);
const socketUrl = (path: string) => `ws://${location.host}${path}${path.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}`;
const context = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive', sinkId: { type: 'none' } } as AudioContextOptions);
const VIDEO = { '720p': { height: 720, bitrate: 2_500_000 }, '480p': { height: 480, bitrate: 1_000_000 } } as const;

let socket: WebSocket | undefined;
let settings: RemoteSettings = defaultRemoteSettings();
let ice: RemoteIceServer[] = [];
const send = (message: FromEngine) => { if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message)); };

/* ---------- shared buses ---------- */
const gameBus = context.createGain(), hostBus = context.createGain();
const gameOut = context.createMediaStreamDestination(); gameOut.channelCount = 2; gameBus.connect(gameOut);
const monitorBus = context.createGain(), monitorGame = context.createGain(), monitorOut = context.createMediaStreamDestination();
monitorGame.gain.value = 0; gameBus.connect(monitorGame).connect(monitorBus); monitorBus.connect(monitorOut);
const monitorElement = new Audio(); monitorElement.srcObject = monitorOut.stream;
/** Short ramps: a hard gain step is audible as a click on air. */
const ramp = (node: GainNode, value: number) => node.gain.setTargetAtTime(value, context.currentTime, 0.008);

/* ---------- capture ---------- */
type Capture = { mode: 'window' | 'snapshot'; stream: MediaStream; audio?: MediaStreamAudioSourceNode; stop(): void };
class CaptureManager {
  report: RemoteEngineReport['capture'] = { state: 'idle', gameAudio: false };
  current?: Capture;
  private wanted?: 'program' | 'game';
  private generation = 0;
  private retry?: ReturnType<typeof setTimeout>;
  get video() { return this.current?.stream.getVideoTracks()[0]; }
  want(source: 'program' | 'game' | undefined) {
    if (source === this.wanted) return;
    this.wanted = source; void this.restart();
  }
  private async restart() {
    const generation = ++this.generation; clearTimeout(this.retry);
    const source = this.wanted;
    if (!source) { this.replace(undefined); this.report = { state: 'idle', gameAudio: false }; await window.riftcastEngine?.releaseCapture().catch(() => {}); return; }
    if (!this.current) this.report = { state: 'starting', gameAudio: false };
    let detail = '';
    try {
      const next = await this.window(source);
      if (generation !== this.generation) { next.stop(); return; }
      this.replace(next);
      next.stream.getVideoTracks()[0].addEventListener('ended', () => { if (this.current === next) void this.restart(); });
      this.report = { state: 'running', mode: 'window', gameAudio: !!next.audio, ...(next.audio ? {} : { detail: '没有取到比赛声音，远端只能听到通话' }) };
      return;
    } catch (error) { detail = error instanceof Error ? error.message : '没有取到画面'; }
    if (generation !== this.generation) return;
    // A closed projector must not leave the remotes with a black picture.
    try {
      if (this.current?.mode !== 'snapshot') {
        const next = await this.snapshot();
        if (generation !== this.generation) { next.stop(); return; }
        this.replace(next);
      }
      this.report = { state: 'running', mode: 'snapshot', gameAudio: false, detail: '没有取到节目画面，正以低帧率发送，且没有比赛声音' };
    } catch {
      if (generation !== this.generation) return;
      this.replace(undefined); this.report = { state: 'failed', gameAudio: false, detail };
    }
    this.retry = setTimeout(() => { if (generation === this.generation) void this.restart(); }, 15000);
  }
  private replace(next?: Capture) {
    const old = this.current; this.current = next;
    old?.audio?.disconnect(); next?.audio?.connect(gameBus);
    for (const peer of peers.values()) peer.refreshVideo();
    old?.stop();
  }
  private async window(source: 'program' | 'game'): Promise<Capture> {
    if (!window.riftcastEngine) throw new Error('请在观澜桌面版中启动远端协作');
    const prepared = await window.riftcastEngine.prepareCapture(source);
    if (!prepared.ok) throw new Error(prepared.detail || '没有找到节目画面窗口');
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 30, max: 30 }, width: { max: 1920 }, height: { max: 1080 } },
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 2 },
    });
    const video = stream.getVideoTracks()[0];
    if (!video) { stream.getTracks().forEach(t => t.stop()); throw new Error('没有取到节目画面'); }
    video.contentHint = 'motion';
    const audio = stream.getAudioTracks().length ? context.createMediaStreamSource(new MediaStream(stream.getAudioTracks())) : undefined;
    return { mode: 'window', stream, audio, stop: () => stream.getTracks().forEach(t => t.stop()) };
  }
  /** Low frame-rate pictures the service already reads from OBS for its own monitor. */
  private snapshot(): Promise<Capture> {
    return new Promise((resolve, reject) => {
      const canvas = document.createElement('canvas'); canvas.width = 960; canvas.height = 540;
      const paint = canvas.getContext('2d')!, stream = canvas.captureStream(15);
      const feed = new WebSocket(`ws://${location.host}/ws/obs-preview?kind=program`); feed.binaryType = 'blob';
      let started = false;
      const stop = () => { feed.onclose = null; feed.close(); stream.getTracks().forEach(t => t.stop()); };
      const timer = setTimeout(() => { if (!started) { stop(); reject(new Error('没有取到节目画面')); } }, 6000);
      feed.onmessage = async event => {
        if (typeof event.data === 'string') return;
        try { const image = await createImageBitmap(event.data as Blob); paint.drawImage(image, 0, 0, canvas.width, canvas.height); image.close(); } catch { return; }
        finally { if (feed.readyState === WebSocket.OPEN) feed.send('next'); }
        if (!started) { started = true; clearTimeout(timer); resolve({ mode: 'snapshot', stream, stop }); }
      };
      feed.onclose = () => { clearTimeout(timer); if (!started) reject(new Error('没有取到节目画面')); else void this.restart(); };
    });
  }
}
const capture = new CaptureManager();

/* ---------- one remote ---------- */
class Peer {
  readonly pc: RTCPeerConnection;
  readonly voice = context.createGain();
  readonly mix = context.createMediaStreamDestination();
  readonly program = context.createGain();
  media: RemotePeerMedia = { state: 'connecting' };
  private signals: SignalQueue;
  private meter: LevelMeter;
  private source?: MediaStreamAudioSourceNode;
  private primer?: HTMLAudioElement;
  private videoSender: RTCRtpSender;
  private offering = false; private offerAgain = false; private wantRestart = false;
  private lostTimer?: ReturnType<typeof setTimeout>;
  private lastBytes?: { at: number; bytes: number };
  constructor(public info: RemoteEnginePeer) {
    this.voice.gain.value = 0; this.program.gain.value = 0; this.voice.connect(this.program);
    this.meter = new LevelMeter(context, this.voice, 16384);
    this.mix.channelCount = 1;
    this.pc = new RTCPeerConnection({ iceServers: ice as RTCIceServer[], bundlePolicy: 'max-bundle' });
    this.pc.addTransceiver(this.mix.stream.getAudioTracks()[0], { direction: 'sendrecv', sendEncodings: [{ maxBitrate: 64000, networkPriority: 'high' }] });
    this.pc.addTransceiver(gameOut.stream.getAudioTracks()[0], { direction: 'sendonly', sendEncodings: [{ maxBitrate: 128000 }] });
    const video = this.pc.addTransceiver('video', { direction: 'sendonly' }); this.videoSender = video.sender;
    // H.264 is the codec Windows machines can encode in hardware beside the game and OBS.
    const codecs = RTCRtpSender.getCapabilities('video')?.codecs ?? [];
    if (codecs.length) video.setCodecPreferences([...codecs.filter(c => /h264/i.test(c.mimeType)), ...codecs.filter(c => !/h264/i.test(c.mimeType))]);
    this.signals = new SignalQueue(this.pc, async () => { this.offering = false; await this.tuneVideo(); if (this.offerAgain) { this.offerAgain = false; void this.offer(); } }, () => this.recover());
    this.pc.onicecandidate = event => send({ type: 'signal', peer: this.info.id, data: { candidate: event.candidate ? event.candidate.toJSON() as Record<string, unknown> : null } });
    this.pc.ontrack = event => {
      if (event.transceiver !== this.pc.getTransceivers()[MEDIA_VOICE]) return;
      const stream = new MediaStream([event.track]);
      this.source?.disconnect(); this.primer?.pause(); this.primer = primeStream(stream);
      this.source = context.createMediaStreamSource(stream); this.source.connect(this.voice);
    };
    this.pc.onconnectionstatechange = () => this.stateChanged();
    this.refreshVideo(); this.apply(info); void this.offer();
  }
  private stateChanged() {
    const state = this.pc.connectionState;
    if (state === 'connected') { clearTimeout(this.lostTimer); this.lostTimer = undefined; this.media = { ...this.media, state: 'connected' }; }
    else if (state === 'disconnected') { this.media = { ...this.media, state: 'connecting' }; this.lostTimer ??= setTimeout(() => this.recover(), 4000); }
    else if (state === 'failed') { this.media = { ...this.media, state: 'failed' }; this.recover(); }
  }
  /** Looks for a new path, for example after a Wi-Fi change or a new address of the relay. */
  recover() {
    clearTimeout(this.lostTimer);
    this.lostTimer = setTimeout(() => { this.lostTimer = undefined; if (this.pc.connectionState !== 'connected' && this.pc.signalingState !== 'closed') this.recover(); }, 8000);
    this.wantRestart = true; this.offering = false; void this.offer();
  }
  private async offer() {
    if (this.offering) { this.offerAgain = true; return; }
    this.offering = true;
    try {
      const restart = this.wantRestart; this.wantRestart = false;
      if (restart && this.pc.signalingState === 'have-local-offer') await this.pc.setLocalDescription({ type: 'rollback' });
      const offer = await this.pc.createOffer({ iceRestart: restart });
      offer.sdp = tuneOpus(offer.sdp!, { useinbandfec: 1, maxaveragebitrate: 96000, stereo: 0 }, MEDIA_VOICE);
      await this.pc.setLocalDescription(offer);
      send({ type: 'signal', peer: this.info.id, data: { description: { type: 'offer', sdp: this.pc.localDescription!.sdp } } });
    } catch { this.offering = false; if (this.pc.signalingState !== 'closed') this.recover(); }
  }
  signal(data: SignalData) { if (data.restart) this.recover(); else this.signals.push(data); }
  /** The main workstation decides who is heard; the remote's own mute button is only the first gate. */
  apply(info: RemoteEnginePeer) {
    const videoChanged = info.video !== this.info.video;
    this.info = info;
    const heard = info.voice && !info.micMuted;
    ramp(this.voice, heard ? 1 : 0); ramp(this.program, heard && info.air ? 1 : 0);
    if (videoChanged) this.refreshVideo();
  }
  configureIce() { try { this.pc.setConfiguration({ iceServers: ice as RTCIceServer[], bundlePolicy: 'max-bundle' }); } catch { /* applied by the next connection */ } }
  refreshVideo() {
    const track = this.info.video && settings.returnQuality !== 'off' ? capture.video ?? null : null;
    void this.videoSender.replaceTrack(track).then(() => this.tuneVideo()).catch(() => {});
  }
  private async tuneVideo() {
    if (settings.returnQuality === 'off') return;
    const target = VIDEO[settings.returnQuality], parameters = this.videoSender.getParameters();
    if (!parameters.encodings?.length) return;
    const height = capture.video?.getSettings().height ?? 1080;
    Object.assign(parameters.encodings[0], { maxBitrate: target.bitrate, maxFramerate: 30, scaleResolutionDownBy: Math.max(1, height / target.height) });
    parameters.degradationPreference = 'maintain-framerate';
    await this.videoSender.setParameters(parameters).catch(() => {});
  }
  level() { this.media.level = this.info.voice && !this.info.micMuted ? Math.round(this.meter.read() * 50) / 50 : 0; }
  async measure() {
    const stats = await this.pc.getStats().catch(() => undefined); if (!stats) return;
    const next: RemotePeerMedia = { state: this.media.state, level: this.media.level, ...pathOf(stats) };
    stats.forEach(item => {
      if (item.type === 'outbound-rtp' && item.kind === 'video') {
        const now = performance.now(); if (this.lastBytes) next.videoKbps = Math.max(0, Math.round((item.bytesSent - this.lastBytes.bytes) * 8 / (now - this.lastBytes.at)));
        this.lastBytes = { at: now, bytes: item.bytesSent };
      }
      if (item.type === 'remote-inbound-rtp' && item.kind === 'audio' && typeof item.fractionLost === 'number') next.lossPercent = Math.max(next.lossPercent ?? 0, Math.round(item.fractionLost * 1000) / 10);
    });
    this.media = next;
  }
  close() { clearTimeout(this.lostTimer); this.pc.close(); this.source?.disconnect(); this.primer?.pause(); this.voice.disconnect(); this.program.disconnect(); this.mix.disconnect(); }
}
const peers = new Map<string, Peer>();

/* ---------- programme slots: one OBS browser source each ---------- */
class Slot {
  readonly input = context.createMediaStreamDestination();
  state: 'idle' | 'connecting' | 'connected' = 'idle';
  private pc?: RTCPeerConnection; private signals?: SignalQueue; private retry?: ReturnType<typeof setTimeout>;
  constructor(readonly number: number) { this.input.channelCount = 1; }
  /** The page in OBS has loaded; it only answers, so every load starts from a new connection. */
  async open() {
    this.close(); this.state = 'connecting';
    const pc = this.pc = new RTCPeerConnection({ iceServers: [], bundlePolicy: 'max-bundle' });
    pc.addTransceiver(this.input.stream.getAudioTracks()[0], { direction: 'sendonly', sendEncodings: [{ maxBitrate: 160000, networkPriority: 'high' }] });
    this.signals = new SignalQueue(pc, () => {}, () => this.again(pc));
    pc.onicecandidate = event => send({ type: 'slot-signal', slot: this.number, data: { candidate: event.candidate ? event.candidate.toJSON() as Record<string, unknown> : null } });
    pc.onconnectionstatechange = () => {
      if (pc !== this.pc) return;
      if (pc.connectionState === 'connected') { clearTimeout(this.retry); this.state = 'connected'; }
      else if (pc.connectionState === 'failed') this.again(pc);
    };
    try {
      await pc.setLocalDescription(await pc.createOffer());
      if (pc === this.pc) send({ type: 'slot-signal', slot: this.number, data: { description: { type: 'offer', sdp: pc.localDescription!.sdp } } });
    } catch { this.again(pc); }
  }
  private again(pc: RTCPeerConnection) { if (pc !== this.pc) return; this.state = 'connecting'; clearTimeout(this.retry); this.retry = setTimeout(() => { if (pc === this.pc) void this.open(); }, 1000); }
  signal(data: SignalData) { this.signals?.push(data); }
  close() { clearTimeout(this.retry); const pc = this.pc; this.pc = undefined; this.signals = undefined; this.state = 'idle'; pc?.close(); }
}
const slots = new Map<number, Slot>();
const slotOf = (number: number) => { let slot = slots.get(number); if (!slot) slots.set(number, slot = new Slot(number)); return slot; };

/* ---------- star wiring: everyone hears everyone else and the main workstation, never themselves ---------- */
const slotUsed = new Map<Peer, number>();
function addPeer(info: RemoteEnginePeer) {
  const peer = new Peer(info);
  hostBus.connect(peer.mix); peer.voice.connect(monitorBus);
  for (const other of peers.values()) { other.voice.connect(peer.mix); peer.voice.connect(other.mix); }
  peers.set(info.id, peer); routeSlot(peer);
}
function removePeer(peer: Peer) {
  peers.delete(peer.info.id); slotUsed.delete(peer);
  hostBus.disconnect(peer.mix); for (const other of peers.values()) other.voice.disconnect(peer.mix);
  peer.close();
}
function routeSlot(peer: Peer) {
  const next = peer.info.air ? peer.info.slot : undefined, old = slotUsed.get(peer);
  if (next === old) return;
  if (old !== undefined) { peer.program.disconnect(slotOf(old).input); slotUsed.delete(peer); }
  if (next !== undefined) { peer.program.connect(slotOf(next).input); slotUsed.set(peer, next); }
}

/* ---------- devices ---------- */
let devices: RemoteDevice[] = [], talk: { id: string; stream: MediaStream; node: MediaStreamAudioSourceNode } | undefined, talkWanted = '';
async function readDevices() {
  const all = await navigator.mediaDevices.enumerateDevices().catch(() => []);
  const defaults = all.filter(d => d.deviceId === 'default');
  devices = all.filter(d => d.deviceId && !['default', 'communications'].includes(d.deviceId) && d.kind !== 'videoinput').map(d => {
    const kind = d.kind === 'audioinput' ? 'input' as const : 'output' as const, system = defaults.find(v => v.kind === d.kind);
    // Chromium names the default entry "Default - <device>"; the group id alone also matches a headset's twin outputs.
    return { id: d.deviceId, label: d.label || (kind === 'input' ? '麦克风' : '扬声器'), kind, isDefault: !!system && (!!d.label && system.label.endsWith(d.label) || !d.label && system.groupId === d.groupId) };
  });
}
async function applyTalkback(id: string) {
  if (id === talkWanted && (!id || talk)) return;
  talkWanted = id; talk?.node.disconnect(); talk?.stream.getTracks().forEach(t => t.stop()); talk = undefined;
  if (!id) return;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: id }, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    if (talkWanted !== id) { stream.getTracks().forEach(t => t.stop()); return; }
    const node = context.createMediaStreamSource(stream); node.connect(hostBus); talk = { id, stream, node };
    stream.getAudioTracks()[0].onended = () => { if (talk?.stream === stream) { talk = undefined; } };
  } catch { /* The device list in the report shows that it is gone; retried with the next device change. */ }
}
async function applyMonitor() {
  const device = devices.find(d => d.id === settings.monitorDevice && d.kind === 'output');
  // The system default output is captured into the programme: playing voices there would put them on air twice.
  if (!device || device.isDefault) { monitorElement.pause(); return; }
  try { await (monitorElement as HTMLAudioElement & { setSinkId(id: string): Promise<void> }).setSinkId(device.id); await monitorElement.play(); }
  catch { monitorElement.pause(); }
}
navigator.mediaDevices.addEventListener('devicechange', () => { void readDevices().then(() => { void applyTalkback(settings.talkbackDevice); return applyMonitor(); }); });

/* ---------- relay self-test: two local ends that may only talk through the relay ---------- */
const relayTests: NonNullable<RemoteEngineReport['relayTests']> = {};
async function testRelay(id: string, servers: RemoteIceServer[]) {
  relayTests[id] = { status: 'running', detail: '正在测试', at: new Date().toISOString() };
  const options = { iceServers: servers as RTCIceServer[], iceTransportPolicy: 'relay' as const };
  const a = new RTCPeerConnection(options), b = new RTCPeerConnection(options);
  let candidates = 0;
  const done = (status: 'ok' | 'failed', detail: string) => { relayTests[id] = { status, detail, at: new Date().toISOString() }; a.close(); b.close(); };
  try {
    a.onicecandidate = e => { if (e.candidate) { candidates++; void b.addIceCandidate(e.candidate).catch(() => {}); } };
    b.onicecandidate = e => { if (e.candidate) void a.addIceCandidate(e.candidate).catch(() => {}); };
    const channel = a.createDataChannel('test');
    const passed = new Promise<boolean>(resolve => {
      const timer = setTimeout(() => resolve(false), 12000);
      b.ondatachannel = e => { e.channel.onmessage = () => { clearTimeout(timer); resolve(true); }; };
      channel.onopen = () => channel.send('ok');
    });
    await a.setLocalDescription(await a.createOffer()); await b.setRemoteDescription(a.localDescription!);
    await b.setLocalDescription(await b.createAnswer()); await a.setRemoteDescription(b.localDescription!);
    if (await passed) done('ok', '声音可以经中转传输');
    else done('failed', candidates ? '已连上中转，但声音传不过去。请检查 UDP 端口范围是否全部转发' : '无法登录中转。请检查 3478 端口转发和连接码');
  } catch { done('failed', '中转测试没有完成，请稍后重试'); }
}

/* ---------- service connection ---------- */
function configure(message: Extract<ToEngine, { type: 'config' }>) {
  const iceChanged = JSON.stringify(ice) !== JSON.stringify(message.ice), before = settings;
  settings = message.settings; ice = message.ice;
  const wanted = new Map(message.peers.map(p => [p.id, p]));
  for (const peer of [...peers.values()]) if (!wanted.has(peer.info.id)) removePeer(peer);
  for (const info of wanted.values()) { const peer = peers.get(info.id); if (!peer) addPeer(info); else { peer.apply(info); routeSlot(peer); } }
  if (iceChanged) for (const peer of peers.values()) peer.configureIce();
  for (const [number, slot] of slots) if (!message.slots.includes(number)) { slot.close(); slots.delete(number); }
  // Nothing is captured while nobody is there to receive it.
  capture.want(peers.size && (settings.returnQuality !== 'off' || settings.gameAudio) ? settings.returnSource : undefined);
  ramp(gameBus, 1); gameOut.stream.getAudioTracks()[0].enabled = settings.gameAudio;
  ramp(monitorGame, settings.monitorGame ? 1 : 0);
  if (before.returnQuality !== settings.returnQuality) for (const peer of peers.values()) peer.refreshVideo();
  void applyTalkback(settings.talkbackDevice); void applyMonitor();
}
let attempt = 0;
function connect() {
  const next = socket = new WebSocket(socketUrl('/ws/remote-engine'));
  next.onopen = () => { attempt = 0; void context.resume(); report(); };
  next.onmessage = event => {
    const message = JSON.parse(event.data as string) as ToEngine;
    if (message.type === 'config') configure(message);
    else if (message.type === 'signal') peers.get(message.peer)?.signal(message.data);
    else if (message.type === 'slot-ready') void slotOf(message.slot).open();
    else if (message.type === 'slot-signal') slots.get(message.slot)?.signal(message.data);
    else if (message.type === 'test-relay') void testRelay(message.relay, message.ice);
  };
  // The calls themselves are peer to peer, so a restart of the service link leaves them running.
  next.onclose = event => { if (event.code === 4005) return; setTimeout(connect, Math.min(5000, 500 * 2 ** attempt++)); };
}
function report() {
  for (const peer of peers.values()) peer.level();
  send({ type: 'report', report: {
    capture: capture.report, devices,
    peers: Object.fromEntries([...peers].map(([id, peer]) => [id, peer.media])),
    slots: Object.fromEntries([...slots].map(([number, slot]) => [number, slot.state])),
    ...(Object.keys(relayTests).length ? { relayTests } : {}),
  } });
}
setInterval(() => { if (peers.size) report(); }, 200);
setInterval(() => { for (const peer of peers.values()) void peer.measure(); if (!peers.size) report(); }, 1000);
void (async () => {
  // Labels stay empty until a microphone was opened once.
  await navigator.mediaDevices.getUserMedia({ audio: true }).then(s => s.getTracks().forEach(t => t.stop())).catch(() => {});
  await readDevices(); await context.resume().catch(() => {}); connect();
})();
