import type { RelayCode, RelayTunnel, TunnelHandlers, parseRelayCode, stunProbe, turnCredential } from './remote-tunnel';

export type { RelayCode, TunnelHandlers, TunnelRequest, TunnelResponse, TunnelSocket } from './remote-tunnel';
export type Tunnel = Pick<RelayTunnel, 'start' | 'stop'>;

export interface RemoteTransport {
  parseRelayCode: typeof parseRelayCode;
  createTunnel(entry: NonNullable<RelayCode['entry']>, handlers: TunnelHandlers): Tunnel;
  turnCredential: typeof turnCredential;
  stunProbe: typeof stunProbe;
}
