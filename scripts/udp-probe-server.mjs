import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { normalizeMainAddress } from '../src/shared/main-subscription.js';
import { probeUdp } from './lib/udp-probe.mjs';

export function createUdpProbeServer(token) {
 if (!token) throw new Error('Set UDP_PROBE_TOKEN before starting the UDP probe service');
 return createServer(async (req, res) => {
  if (req.method !== 'POST' || req.url !== '/probe') return res.writeHead(404).end();
  if (req.headers.authorization !== 'Bearer ' + token) return res.writeHead(401).end();
  try {
   const hostname = normalizeMainAddress(req.headers['x-probe-host']);
   const port = Number(req.headers['x-probe-port']);
   const mode = req.headers['x-probe-mode'];
   if (!Number.isInteger(port) || port < 1 || port > 65535 || !['quic', 'udp'].includes(mode))
    return res.writeHead(400).end();
   const status = await probeUdp({ hostname, port, mode });
   res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({ status }));
  } catch { res.writeHead(400).end(); }
 });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
 const port = Number(process.env.UDP_PROBE_PORT || 8789);
 createUdpProbeServer(process.env.UDP_PROBE_TOKEN).listen(port, '127.0.0.1', () => {
  console.log('UDP probe service listening on 127.0.0.1:' + port);
 });
}
