import { diff } from '../shared/remote-patch';
import type { RemoteView } from '../shared/remote';
import type { BroadcastState } from '../shared/types';
import type { StoredLink } from './remote-access';
import { directorState, needsConsole, remoteConsole, summary } from './remote-view';

export interface ViewHost {
  getState: () => BroadcastState;
  productionStatus: () => Promise<unknown>;
  outputs: () => Promise<{ streaming: boolean; recording: boolean }>;
}
type Frame = { view: RemoteView; full: string; rev: number; base?: number; patch?: string };
export interface Viewer {
  link: StoredLink;
  rev?: number;
  lastSent?: number;
  queued: number;
  draining?: boolean;
  sendText: (text: string) => void;
}

export class RemoteStream {
  private frames = new Map<string, Frame>();
  private revision = 0;
  private changed = 0;
  private computed = new Map<string, number>();
  private sampled = new Map<string, number>();
  private live = { streaming: false, recording: false };
  private console?: RemoteView['console'];
  private polled = -Infinity;
  private polling = false;
  constructor(private host: ViewHost) {}
  dirty() { this.changed++; }
  clear() {
    this.frames.clear(); this.computed.clear(); this.sampled.clear(); this.console = undefined;
    this.polled = -Infinity;
  }
  private async poll(consoleNeeded: boolean) {
    this.polling = true;
    try {
      const [outputs, status] = await Promise.allSettled([this.host.outputs(), consoleNeeded ? this.host.productionStatus() : undefined]);
      this.live = outputs.status === 'fulfilled' ? outputs.value : { streaming: false, recording: false };
      this.console = status.status === 'fulfilled' && status.value ? remoteConsole(status.value) : undefined;
    } catch { this.console = undefined; }
    finally { this.polling = false; this.dirty(); }
  }
  private frame(key: string, view: RemoteView) {
    const previous = this.frames.get(key);
    this.computed.set(key, this.changed);
    const ops = previous ? diff(previous.view, view) : undefined;
    if (previous && !ops?.length) return previous;
    const rev = ++this.revision;
    const full = JSON.stringify({ type: 'state', rev, view });
    const frame: Frame = { rev, view, full };
    if (previous && ops) {
      const patch = JSON.stringify({ type: 'patch', rev, base: previous.rev, ops });
      if (Buffer.byteLength(patch) <= Buffer.byteLength(full) * .6) {
        frame.patch = patch; frame.base = previous.rev;
      }
    }
    this.frames.set(key, frame);
    return frame;
  }
  flush(viewers: Viewer[], now = Date.now()) {
    if (!viewers.length) return;
    const state = this.host.getState(), connected = state.connections.obs.status === 'connected';
    const consoleNeeded = viewers.some(v => needsConsole(v.link.kind, v.link.capabilities));
    if (connected && !this.polling && now - this.polled >= 1000) {
      this.polled = now;
      void this.poll(consoleNeeded);
    }
    let small: RemoteView['summary'] | undefined, large: BroadcastState | undefined;
    for (const v of viewers) {
      if (v.queued > 256 * 1024) { v.draining = true; v.rev = undefined; }
      if (v.draining && v.queued > 0) continue;
      v.draining = false;
      const { kind, capabilities } = v.link;
      const period = kind === 'director' ? 250 : 500;
      if (now - (v.lastSent ?? -Infinity) < period) continue;
      const withConsole = needsConsole(kind, capabilities), key = withConsole ? 'console' : kind;
      let frame = this.frames.get(key);
      if (!frame || (this.computed.get(key) !== this.changed && now - (this.sampled.get(key) ?? -Infinity) >= period)) {
        this.sampled.set(key, now);
        const view: RemoteView = { summary: small ??= summary(state, connected ? this.live : { streaming: false, recording: false }) };
        if (kind === 'director') view.state = large ??= directorState(state);
        if (withConsole && connected && this.console) view.console = this.console;
        frame = this.frame(key, view);
      }
      if (frame.rev === v.rev) continue;
      v.sendText(frame.patch && frame.base === v.rev ? frame.patch : frame.full);
      v.rev = frame.rev;
      v.lastSent = now;
    }
  }
}
