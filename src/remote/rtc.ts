import type { SignalData } from '../../shared/remote';

/** Order of the media sections. The call engine always offers, so both sides can rely on it. */
export const MEDIA_VOICE = 0, MEDIA_GAME = 1, MEDIA_VIDEO = 2;

/** Adds or replaces Opus format parameters in one media section (or all audio sections). */
export function tuneOpus(sdp: string, params: Record<string, string | number>, section?: number): string {
  const parts = sdp.split(/(?=^m=)/m);
  return parts.map((part, index) => {
    if (!part.startsWith('m=audio') || section !== undefined && index - 1 !== section) return part;
    const payload = /^a=rtpmap:(\d+) opus\/48000/mi.exec(part)?.[1];
    if (!payload) return part;
    const line = new RegExp(`^a=fmtp:${payload} (.*?)\\r?$`, 'm').exec(part);
    const values = new Map((line?.[1] ?? 'minptime=10;useinbandfec=1').split(';').map(v => v.trim().split('=') as [string, string]).filter(v => v[0]));
    for (const [key, value] of Object.entries(params)) values.set(key, String(value));
    const next = `a=fmtp:${payload} ${[...values].map(([k, v]) => `${k}=${v}`).join(';')}`;
    return line ? part.replace(line[0].replace(/\r$/, ''), next) : part.replace(new RegExp(`^(a=rtpmap:${payload} .*?)(\\r?)$`, 'm'), `$1$2\n${next}$2`);
  }).join('');
}

/** Applies remote descriptions and candidates strictly in arrival order; early candidates wait. */
export class SignalQueue {
  private chain: Promise<void> = Promise.resolve();
  private early: RTCIceCandidateInit[] = [];
  constructor(private pc: RTCPeerConnection, private onDescription: (type: string) => Promise<void> | void, private onError: (error: unknown) => void) {}
  push(data: SignalData) {
    this.chain = this.chain.then(async () => {
      if (this.pc.signalingState === 'closed') return;
      if (data.description) {
        await this.pc.setRemoteDescription(data.description as RTCSessionDescriptionInit);
        for (const candidate of this.early.splice(0)) await this.pc.addIceCandidate(candidate).catch(() => {});
        await this.onDescription(data.description.type);
      } else if (data.candidate) {
        const candidate = data.candidate as RTCIceCandidateInit;
        if (!this.pc.remoteDescription) { if (this.early.length < 100) this.early.push(candidate); }
        // A candidate of a superseded ICE generation is harmless to lose.
        else await this.pc.addIceCandidate(candidate).catch(() => {});
      }
    }).catch(error => { if (this.pc.signalingState !== 'closed') this.onError(error); });
  }
}

export interface PathStats { path?: 'direct' | 'relay'; rttMs?: number }
export function pathOf(stats: RTCStatsReport): PathStats {
  let pair: Record<string, unknown> | undefined;
  stats.forEach(item => { if (item.type === 'transport' && item.selectedCandidatePairId) pair = stats.get(item.selectedCandidatePairId); });
  if (!pair) return {};
  const local = stats.get(String(pair.localCandidateId)), remote = stats.get(String(pair.remoteCandidateId));
  // A relayed local route may carry the type prflx, and then only relayProtocol tells it apart. The same route seen
  // from the other side is an unknown address, so each end reports what it knows and the service combines both.
  return {
    path: local?.relayProtocol || local?.candidateType === 'relay' || remote?.candidateType === 'relay' ? 'relay' : 'direct',
    ...(typeof pair.currentRoundTripTime === 'number' ? { rttMs: Math.round(pair.currentRoundTripTime * 1000) } : {}),
  };
}

/** RMS of a voice, mapped so that normal speech fills most of the meter. */
export class LevelMeter {
  private data: Float32Array<ArrayBuffer>;
  readonly node: AnalyserNode;
  /** samples: at least as long as the time between two reads, or short sounds fall into the gap. */
  constructor(context: AudioContext, source: AudioNode, samples: 4096 | 16384) {
    this.node = context.createAnalyser(); this.node.fftSize = samples; source.connect(this.node);
    this.data = new Float32Array(this.node.fftSize);
  }
  read(): number {
    this.node.getFloatTimeDomainData(this.data);
    let sum = 0; for (const value of this.data) sum += value * value;
    const db = 20 * Math.log10(Math.sqrt(sum / this.data.length) || 1e-6);
    return Math.max(0, Math.min(1, (db + 55) / 45));
  }
}

/** Remote WebRTC audio stays silent in Web Audio until a media element also plays the stream. */
export function primeStream(stream: MediaStream): HTMLAudioElement {
  const element = new Audio(); element.muted = true; element.srcObject = stream; void element.play().catch(() => {});
  return element;
}
