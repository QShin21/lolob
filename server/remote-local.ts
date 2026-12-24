import type { Express } from 'express';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer } from 'ws';
import { RemoteGateway, type GatewayHost } from './remote-gateway';
import { isLoopback, validOrigin, validToken } from './security';
import { safeError } from './remote-actions';
import { ValidationError } from './state';

export async function mountRemote(app: Express, host: GatewayHost, authorize: (token: unknown) => void) {
  const gateway = new RemoteGateway(host);
  await gateway.initialize();
  app.use('/api/remote', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!isLoopback(req.socket.remoteAddress)) { res.status(403).json({ error: '远端协作仅支持本机管理' }); return; }
    if (req.method === 'GET') {
      if (req.path === '/') res.json(gateway.snapshot());
      else if (req.path === '/engine') res.json({ token: gateway.engineToken, url: gateway.engineUrl });
      else res.status(404).json({ error: '接口不存在' });
      return;
    }
    try {
      authorize(req.headers['x-seat-token']);
      res.json(await gateway.update(req.method, req.path, req.body));
    } catch (e) { res.status(e instanceof ValidationError ? 400 : 503).json({ error: safeError(e) }); }
  });
  const local = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024, perMessageDeflate: false });
  function upgrade(url: URL, req: IncomingMessage, socket: Duplex, head: Buffer) {
    const engine = url.pathname === '/ws/remote-engine', hostView = url.pathname === '/ws/remote-host';
    const slot = url.searchParams.get('slot') ?? '';
    if (!isLoopback(req.socket.remoteAddress) || !validOrigin(req.headers.origin, host.port, false) ||
      !hostView && (!validToken(url.searchParams.get('token'), gateway.engineToken) ||
        !engine && (url.pathname !== '/ws/remote-slot' || !/^[1-4]$/.test(slot)))) {
      socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return;
    }
    local.handleUpgrade(req, socket, head, ws => {
      if (hostView) gateway.attachHost(ws);
      else gateway.attachLocal(ws, engine ? undefined : Number(slot));
    });
  }
  return { upgrade, broadcast: () => gateway.broadcast(), shutdown: async () => {
    await gateway.shutdown();
    for (const ws of local.clients) ws.terminate();
    local.close();
  } };
}
