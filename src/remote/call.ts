import type { RemoteIceServer, SignalData } from '../../shared/remote';
import { LevelMeter, MEDIA_GAME, MEDIA_VIDEO, MEDIA_VOICE, pathOf, SignalQueue, tuneOpus } from './rtc';

export type MicProblem = 'denied' | 'missing' | 'busy';
export interface CallState { state: 'idle' | 'connecting' | 'connected' | 'lost'; path?: 'direct' | 'relay'; rttMs?: number; delayMs?: number; video: boolean }
const withSink = (element: HTMLMediaElement) => element as HTMLMediaElement & { setSinkId?(id: string): Promise<void> };

/** Opens a microphone, or explains why that is not possible. */
export async function openMicrophone(deviceId?: string): Promise<{ stream: MediaStream } | { problem: MicProblem }> {
  const audio = { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1, ...(deviceId ? { deviceId: { exact: deviceId } } : {}) };
  try { return { stream: await navigator.mediaDevices.getUserMedia({ audio }) }; }
  catch (error) {
    const name = error instanceof DOMException ? error.name : '';
    // A headset chosen last time may be unplugged today.
    if (deviceId && ['OverconstrainedError', 'NotFoundError'].includes(name)) return openMicrophone();
    return { problem: name === 'NotAllowedError' || name === 'SecurityError' ? 'denied' : name === 'NotFoundError' ? 'missing' : 'busy' };
  }
}

/** The remote end of the star: one connection to the call engine of the main workstation. */
export class RemoteCall {
  state: CallState = { state: 'idle', video: false };
  readonly voices = new Audio();
  /** Picture and game sound share one element so the browser keeps them in step. */
  screen?: HTMLVideoElement;
  private listeners = new Set<() => void>();
  private pc?: RTCPeerConnection; private queue?: SignalQueue; private ice: RemoteIceServer[] = [];
  private mic?: MediaStreamTrack; private program = new MediaStream(); private sink = ''; private volume = { voices: 1, game: 0.7 };
  private lost?: ReturnType<typeof setTimeout>; private poll?: ReturnType<typeof setInterval>;
  private decode?: { frames: number; time: number };
  constructor(private send: (data: SignalData) => void, private report: (stats: { delayMs?: number; relayed: boolean }) => void) { this.voices.autoplay = true; }
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  snapshot = () => this.state;
  private set(patch: Partial<CallState>) { this.state = { ...this.state, ...patch }; for (const listener of this.listeners) listener(); }

  configure(ice: RemoteIceServer[]) { this.ice = ice; try { this.pc?.setConfiguration({ iceServers: ice as RTCIceServer[], bundlePolicy: 'max-bundle' }); } catch { /* used by the next connection */ } }
  /** Forget the media connection; the engine sends a new offer for a new place in the call. */
  reset() {
    clearTimeout(this.lost); this.pc?.close(); this.pc = undefined; this.queue = undefined; this.decode = undefined;
    for (const track of this.program.getTracks()) this.program.removeTrack(track);
    this.set({ state: 'connecting', video: false, path: undefined, rttMs: undefined, delayMs: undefined });
  }
  signal(data: SignalData) {
    if (data.description?.type === 'offer' && !this.pc) this.create();
    this.queue?.push(data);
  }
  private create() {
    const pc = this.pc = new RTCPeerConnection({ iceServers: this.ice as RTCIceServer[], bundlePolicy: 'max-bundle' });
    const section = (transceiver: RTCRtpTransceiver) => pc.getTransceivers().indexOf(transceiver);
    this.queue = new SignalQueue(pc, async () => {
      const voice = pc.getTransceivers()[MEDIA_VOICE];
      if (voice) { voice.direction = 'sendrecv'; await voice.sender.replaceTrack(this.mic ?? null); }
      const answer = await pc.createAnswer();
      answer.sdp = tuneOpus(answer.sdp!, { stereo: 1, 'sprop-stereo': 0, maxaveragebitrate: 128000 }, MEDIA_GAME);
      await pc.setLocalDescription(answer);
      this.send({ description: { type: 'answer', sdp: pc.localDescription!.sdp } });
    }, () => this.send({ restart: true }));
    pc.onicecandidate = event => this.send({ candidate: event.candidate ? event.candidate.toJSON() as Record<string, unknown> : null });
    pc.ontrack = event => {
      const index = section(event.transceiver);
      if (index === MEDIA_VOICE) {
        (event.receiver as RTCRtpReceiver & { jitterBufferTarget?: number | null }).jitterBufferTarget = 0;
        this.voices.srcObject = new MediaStream([event.track]); void this.voices.play().catch(() => {});
      } else {
        this.program.addTrack(event.track); this.showOn(this.screen);
        if (index === MEDIA_VIDEO) { const seen = () => this.set({ video: !event.track.muted }); event.track.onmute = seen; event.track.onunmute = seen; seen(); }
      }
    };
    pc.onconnectionstatechange = () => {
      if (pc !== this.pc) return;
      if (pc.connectionState === 'connected') { clearTimeout(this.lost); this.lost = undefined; this.set({ state: 'connected' }); }
      else if (['disconnected', 'failed'].includes(pc.connectionState)) {
        this.set({ state: 'lost' });
        this.lost ??= setTimeout(() => { this.lost = undefined; if (pc === this.pc && pc.connectionState !== 'connected') this.send({ restart: true }); }, 6000);
      }
    };
    clearInterval(this.poll); this.poll = setInterval(() => void this.measure(), 1000);
  }
  private async measure() {
    const pc = this.pc; if (!pc || pc.connectionState !== 'connected') return;
    const stats = await pc.getStats(), path = pathOf(stats); let delayMs: number | undefined;
    stats.forEach(item => {
      if (item.type !== 'inbound-rtp' || item.kind !== 'video' || !item.framesDecoded) return;
      const now = { frames: item.framesDecoded as number, time: (item.totalProcessingDelay as number) ?? 0 }, last = this.decode; this.decode = now;
      // From the first packet of a frame to its decoded picture, plus the way here, plus capture, encoding and one display refresh.
      if (last && now.frames > last.frames) delayMs = Math.round((path.rttMs ?? 0) / 2 + (now.time - last.time) / (now.frames - last.frames) * 1000 + 60);
    });
    if (delayMs !== undefined && this.state.delayMs !== undefined) delayMs = Math.round(this.state.delayMs * 0.7 + delayMs * 0.3);
    delayMs ??= this.state.delayMs;
    this.report({ relayed: path.path === 'relay', ...(delayMs !== undefined ? { delayMs } : {}) });
    this.set({ ...path, ...(delayMs !== undefined ? { delayMs } : {}) });
  }
  async setMic(track?: MediaStreamTrack) { this.mic = track; await this.pc?.getTransceivers()[MEDIA_VOICE]?.sender.replaceTrack(track ?? null).catch(() => {}); }
  showOn(element?: HTMLVideoElement) {
    this.screen = element; if (!element) return;
    if (element.srcObject !== this.program) element.srcObject = this.program;
    element.volume = this.volume.game; void this.applySink(element); void element.play().catch(() => {});
  }
  setVolume(kind: 'voices' | 'game', value: number) { this.volume[kind] = value; if (kind === 'voices') this.voices.volume = value; else if (this.screen) this.screen.volume = value; }
  private async applySink(element: HTMLMediaElement) { try { if (withSink(element).setSinkId) await withSink(element).setSinkId!(this.sink); } catch { /* keeps the system default */ } }
  setOutput(id: string) { this.sink = id; void this.applySink(this.voices); if (this.screen) void this.applySink(this.screen); }
  /** Browsers hold back sound until the first click on the page. */
  resume() { void this.voices.play().catch(() => {}); void this.screen?.play().catch(() => {}); }
  close() { clearInterval(this.poll); clearTimeout(this.lost); this.pc?.close(); this.pc = undefined; this.queue = undefined; this.voices.pause(); this.voices.srcObject = null; this.set({ state: 'idle', video: false }); }
}

/** Microphone level for the check screen and the "my microphone" meter. */
export class MicLevel {
  private context = new AudioContext(); private meter: LevelMeter; private source: MediaStreamAudioSourceNode;
  constructor(stream: MediaStream) { this.source = this.context.createMediaStreamSource(stream); this.meter = new LevelMeter(this.context, this.source, 4096); void this.context.resume(); }
  read() { return this.meter.read(); }
  close() { this.source.disconnect(); void this.context.close().catch(() => {}); }
}
export async function playTestTone(sink: string) {
  const context = new AudioContext(), gain = context.createGain(), now = context.currentTime;
  try { if (sink) await (context as AudioContext & { setSinkId?(id: string): Promise<void> }).setSinkId?.(sink); } catch { /* the default device still proves that sound works */ }
  gain.connect(context.destination); gain.gain.setValueAtTime(0, now);
  for (const [index, frequency] of [523, 659, 784].entries()) {
    const tone = context.createOscillator(), at = now + 0.05 + index * 0.22; tone.frequency.value = frequency; tone.connect(gain);
    gain.gain.setTargetAtTime(0.18, at, 0.01); gain.gain.setTargetAtTime(0, at + 0.14, 0.03); tone.start(at); tone.stop(at + 0.22);
  }
  await new Promise(resolve => setTimeout(resolve, 1000)); await context.close();
}
