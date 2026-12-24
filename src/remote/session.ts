import { MicLevel, openMicrophone, RemoteCall, type MicProblem } from './call';
import { RemoteConnection } from './connection';

export interface AudioDevice { id: string; label: string }
export interface SessionState {
  joined: boolean;
  /** Joined earlier in this tab; only a click is missing, because browsers require one for sound. */
  returning: boolean;
  muted: boolean; held: boolean;
  inputs: AudioDevice[]; outputs: AudioDevice[]; input: string; output: string;
  mic: 'off' | 'opening' | 'ready' | MicProblem;
  micLost: boolean; outputLost: boolean;
  headphones: boolean;
  volume: { voices: number; game: number };
}
const store = {
  get(key: string) { try { return localStorage.getItem(`guanlan-remote-${key}`) ?? ''; } catch { return ''; } },
  set(key: string, value: string) { try { localStorage.setItem(`guanlan-remote-${key}`, value); } catch { /* private window: choices last for this page only */ } },
};
const savedVolume = (key: string, fallback: number) => { const value = Number(store.get(key) || NaN); return value >= 0 && value <= 1 ? value : fallback; };

/** One person at one page: the control connection, the call and the devices in front of them. */
export class RemoteSession {
  readonly connection: RemoteConnection;
  readonly call: RemoteCall;
  state: SessionState = {
    joined: false, returning: sessionStorage.getItem('guanlan-remote-joined') === '1', muted: true, held: false,
    inputs: [], outputs: [], input: store.get('input'), output: store.get('output'), mic: 'off', micLost: false, outputLost: false,
    headphones: !!store.get('headphones') && store.get('headphones') === (store.get('output') || 'default'),
    volume: { voices: savedVolume('voices', 1), game: savedVolume('game', 0.7) },
  };
  private listeners = new Set<() => void>();
  private stream?: MediaStream; private meter?: MicLevel; private opening = 0;
  constructor(token: string) {
    this.connection = new RemoteConnection(token);
    this.call = new RemoteCall(data => this.connection.signal(data), stats => this.connection.stats(stats));
    this.connection.onSignal = data => this.call.signal(data);
    this.connection.onIce = ice => this.call.configure(ice);
    this.connection.onPlace = () => this.call.reset();
    this.call.setOutput(this.state.output); this.call.setVolume('voices', this.state.volume.voices); this.call.setVolume('game', this.state.volume.game);
    let rights = '';
    this.connection.subscribe(() => {
      const caps = this.connection.state.self?.capabilities, next = caps ? String(caps.includes('voice')) : rights;
      if (next !== rights) { rights = next; if (next === 'false') this.closeMic(); }
      this.applyMute();
    });
    navigator.mediaDevices?.addEventListener('devicechange', () => void this.listDevices());
  }
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  snapshot = () => this.state;
  private set(patch: Partial<SessionState>) { this.state = { ...this.state, ...patch }; for (const listener of this.listeners) listener(); }

  get canSpeak() { return !!this.connection.state.self?.capabilities.includes('voice'); }
  get blocked() { const { self, people } = this.connection.state; return !!people.find(person => person.id === self?.id)?.blocked; }
  level() { return this.state.mic === 'ready' ? this.meter?.read() ?? 0 : 0; }

  async listDevices() {
    const all = await navigator.mediaDevices.enumerateDevices().catch(() => []);
    // Chrome lists the system default twice; "" stands for it here.
    const list = (kind: MediaDeviceKind) => all.filter(d => d.kind === kind && d.label && !['default', 'communications'].includes(d.deviceId)).map(d => ({ id: d.deviceId, label: d.label }));
    const inputs = list('audioinput'), outputs = list('audiooutput');
    const outputLost = !!this.state.output && outputs.length > 0 && !outputs.some(d => d.id === this.state.output);
    this.set({ inputs, outputs, outputLost: this.state.joined && outputLost });
    if (outputLost && !this.state.joined) this.chooseOutput('');
  }
  async openMic(input = this.state.input) {
    const run = ++this.opening; this.set({ mic: 'opening' });
    const result = await openMicrophone(input || undefined);
    if (run !== this.opening) { if ('stream' in result) result.stream.getTracks().forEach(track => track.stop()); return; }
    this.releaseMic();
    if ('problem' in result) { this.set({ mic: result.problem }); await this.call.setMic(); void this.listDevices(); return; }
    this.stream = result.stream; const track = result.stream.getAudioTracks()[0];
    this.meter = new MicLevel(result.stream);
    track.onended = () => { if (this.stream !== result.stream) return; this.releaseMic(); this.set({ mic: 'off', micLost: true, muted: true }); this.applyMute(); void this.call.setMic(); void this.listDevices(); };
    this.applyMute(); await this.call.setMic(track); this.set({ mic: 'ready', micLost: false }); void this.listDevices();
  }
  private releaseMic() { this.meter?.close(); this.meter = undefined; const stream = this.stream; this.stream = undefined; stream?.getTracks().forEach(track => track.stop()); }
  closeMic() { this.opening++; this.releaseMic(); this.set({ mic: 'off', muted: true, held: false }); void this.call.setMic(); this.applyMute(); }
  chooseInput(id: string) { store.set('input', id); this.set({ input: id }); void this.openMic(id); }
  chooseOutput(id: string) {
    store.set('output', id); this.call.setOutput(id);
    this.set({ output: id, outputLost: false, headphones: store.get('headphones') === (id || 'default') });
  }
  confirmHeadphones(on: boolean) { store.set('headphones', on ? this.state.output || 'default' : ''); this.set({ headphones: on }); }
  setVolume(kind: 'voices' | 'game', value: number) { store.set(kind, String(value)); this.call.setVolume(kind, value); this.set({ volume: { ...this.state.volume, [kind]: value } }); }

  private told?: boolean;
  private applyMute() {
    const silent = !this.stream || this.state.muted || this.state.held || !this.canSpeak || this.blocked;
    for (const track of this.stream?.getAudioTracks() ?? []) track.enabled = !silent;
    // Tell the others what is actually heard; being blocked is already known to the main workstation.
    const muted = !this.stream || this.state.muted || this.state.held;
    if (this.told !== muted) { this.told = muted; this.connection.mic(muted); }
  }
  async toggleMute() {
    if (!this.canSpeak || this.blocked) return;
    if (this.state.muted && this.state.mic !== 'ready') { await this.openMic(); if ((this.state as SessionState).mic !== 'ready') return; }
    this.set({ muted: !this.state.muted }); this.applyMute();
  }
  hold(on: boolean) { if (this.state.held !== on) { this.set({ held: on }); this.applyMute(); } }

  /** Must run inside a click: that click also unlocks sound playback. */
  join() {
    sessionStorage.setItem('guanlan-remote-joined', '1');
    this.set({ joined: true }); this.connection.video(true); this.call.resume(); void this.listDevices();
  }
  leave() { sessionStorage.removeItem('guanlan-remote-joined'); this.closeMic(); this.call.close(); this.connection.leave(); this.set({ joined: false, returning: false }); }
}
