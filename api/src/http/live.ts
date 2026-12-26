import type { IncomingMessage, Server } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import type { Change, Ctx } from '../context.js';
import { actorFromToken, COOKIE } from './auth.js';

type Signal = Omit<Change, 'supplierIds'> & { supplierIds: string[] | 'all' };

/** Browsers always send an Origin. Another website's page must not be able to open this socket. */
function sameSite(req: IncomingMessage): boolean {
  const { origin, host } = req.headers;
  return !origin || (URL.canParse(origin) && new URL(origin).host === host);
}

/** Sends "read this again" signals. Suppliers get only signals about themselves, without any figures or names. */
export function attachLive(ctx: Ctx, server: Server) {
  const wss = new WebSocketServer({ noServer: true });
  const sockets = new Map<WebSocket, { staff: boolean; supplierId: string | null }>();

  server.on('upgrade', async (req, socket, head) => {
    const token = req.headers.cookie?.split('; ').find((x) => x.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
    const actor = req.url === '/api/live' && sameSite(req) ? await actorFromToken(ctx, token) : null;
    if (!actor) return socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n');
    wss.handleUpgrade(req, socket, head, (ws) => {
      sockets.set(ws, { staff: actor.role !== 'supplier', supplierId: actor.supplierId?.toHexString() ?? null });
      ws.on('close', () => sockets.delete(ws)).on('error', () => ws.terminate());
    });
  });

  ctx.events.on('change', ({ topic, rfqId, supplierIds }: Signal) => {
    const text = JSON.stringify({ topic, rfqId });
    for (const [ws, who] of sockets) {
      const allowed = who.staff || supplierIds === 'all' || (who.supplierId && supplierIds.includes(who.supplierId));
      if (allowed && ws.readyState === WebSocket.OPEN) ws.send(text);
    }
  });
  const beat = setInterval(() => sockets.forEach((_, ws) => ws.ping()), 25_000); // keeps proxies from closing quiet sockets
  beat.unref();
}
