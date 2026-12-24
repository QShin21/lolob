export interface RelayCode { name: string; entry?: { url: string; key: string }; turn?: { host: string; port: number; tcp: boolean; secret: string } }
export interface TunnelRequest { method: 'GET' | 'HEAD'; path: string; query: string; headers: Record<string, string>; ip: string }
export interface TunnelResponse { head(status: number, headers: Record<string, string>): void; write(chunk: Buffer): Promise<boolean>; end(): void; readonly aborted: boolean }
export interface TunnelSocket { send(text: string): number; readonly queued: number; close(code?: number, reason?: string): void; onMessage: (text: string) => void; onClose: (code: number, reason: string) => void }
export interface TunnelHandlers {
  http(request: TunnelRequest, response: TunnelResponse): void;
  /** 返回 null 表示拒绝（403）。 */
  socket(request: TunnelRequest, accept: () => TunnelSocket): void | null;
  status(state: 'connecting' | 'online' | 'offline' | 'rejected', detail?: string): void;
}
export interface Tunnel { start(): void; stop(): Promise<void> }
export interface RemoteTransport {
  parseRelayCode(text: unknown): RelayCode;
  createTunnel(entry: { url: string; key: string }, handlers: TunnelHandlers): Tunnel;
  turnCredential(secret: string, label: string, ttlSeconds: number, now?: number): { username: string; credential: string };
  stunProbe(address: string, port: number, timeoutMs?: number): Promise<{ address: string; port: number }>;
}
