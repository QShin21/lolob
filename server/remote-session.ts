import { REMOTE_PROTOCOL, remoteCloseCodes, type FromRemote, type RemoteEnginePeer, type RemoteErrorCode, type RemotePeerMedia, type RemotePerson, type ToRemote } from '../shared/remote';
import { randomToken, type StoredLink } from './remote-access';
import { fromRemote } from './remote-media';
import type { TunnelSocket } from './remote-transport';
import type { Viewer } from './remote-stream';

const errors: Partial<Record<RemoteErrorCode, string>> = {
  'bad-link': '协作链接无效', 'bound-elsewhere': '此链接已绑定其他设备', 'too-many-attempts': '尝试过于频繁，请稍后再试',
  stopped: '主控端已停止协作', revoked: '链接已作废', full: '在线人数已满', replaced: '此链接已在新连接中打开',
  version: '协作协议版本不匹配', busy: '请求过于频繁', failed: '主控端暂不可用',
};

export class RemoteSession implements Viewer {
  id = randomToken(12);
  session = '';
  disconnectedUntil?: number;
  link!: StoredLink;
  assetKey = '';
  mic = true;
  video = true;
  delayMs?: number;
  relayed?: boolean;
  rev?: number;
  lastSent?: number;
  closed = false;
  private signals: number[] = [];
  private messages: number[] = [];
  private timeout: NodeJS.Timeout;
  private started = false;
  constructor(private socket: TunnelSocket, readonly relay: string, readonly ip: string,
    receive: (session: RemoteSession, message: FromRemote) => void,
    private leave: (session: RemoteSession, reason?: RemoteErrorCode | 'leave') => void) {
    this.timeout = setTimeout(() => this.close('invalid'), 8000);
    socket.onClose = () => this.close();
    socket.onMessage = text => {
      if (this.closed) return;
      try {
        const now = Date.now();
        this.messages = this.messages.filter(t => now - t < 1000);
        if (this.messages.push(now) > 100) return this.close('busy');
        const m = fromRemote(text);
        if (m.type === 'hello') {
          if (this.started) return this.close('invalid');
          this.started = true;
          clearTimeout(this.timeout);
          if (m.protocol !== REMOTE_PROTOCOL) return this.close('version');
        } else if (!this.link) return this.close('invalid');
        if (m.type === 'signal') {
          this.signals = this.signals.filter(t => now - t < 1000);
          if (this.signals.push(now) > 40) return this.close('invalid');
        }
        receive(this, m);
      } catch { this.close('invalid'); }
    };
  }
  resume(previous: RemoteSession) {
    this.id = previous.id;
    this.mic = previous.mic;
    this.video = previous.video;
    this.delayMs = previous.delayMs;
  }
  get queued() { return this.socket.queued; }
  get micMuted() { return this.mic || this.link.muted || !this.link.capabilities.includes('voice'); }
  person(media: RemotePeerMedia = { state: 'idle' }): RemotePerson {
    const { name, kind, slot } = this.link;
    return { id: this.id, name, kind, onAir: !!slot, micMuted: this.micMuted, blocked: this.link.muted, media: {
      ...media, delayMs: this.delayMs ?? media.delayMs, ...(media.path && this.relayed ? { path: 'relay' as const } : {}),
    } };
  }
  config(): RemoteEnginePeer {
    const { name, slot, capabilities } = this.link;
    return { id: this.id, name, slot, voice: capabilities.includes('voice'), air: !!slot, micMuted: this.micMuted, video: this.video };
  }
  send(m: ToRemote) { this.sendText(JSON.stringify(m)); }
  sendText(text: string) {
    if (this.closed) return;
    try { this.socket.send(text); } catch { this.disconnect(); }
  }
  disconnect() {
    if (this.closed) return;
    this.close();
    try { this.socket.close(1011); } catch {}
  }
  close(code?: RemoteErrorCode | 'leave') {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timeout);
    if (code === 'leave') {
      try { this.socket.close(1000); } catch {}
    } else if (code) {
      const bye: ToRemote = { type: 'bye', code, error: errors[code] ?? '协作消息无效' };
      try { this.socket.send(JSON.stringify(bye)); } catch {}
      try { this.socket.close(remoteCloseCodes[code], code); } catch {}
    }
    this.leave(this, code);
  }
}
