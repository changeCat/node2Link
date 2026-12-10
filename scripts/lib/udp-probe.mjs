import { createSocket } from 'node:dgram';
import { lookup } from 'node:dns/promises';
import { randomBytes } from 'node:crypto';

function probePacket(mode) {
 if (mode !== 'quic') return Buffer.from([0]);
 // RFC 9000 §§5.2.2, 6.3: a reserved version elicits a negotiation reply.
 const packet = Buffer.alloc(1200);
 packet[0] = 0xc0;
 packet.writeUInt32BE(0x0a0a0a0a, 1);
 packet[5] = packet[14] = 8;
 randomBytes(8).copy(packet, 6);
 randomBytes(8).copy(packet, 15);
 return packet;
}

export function probeUdp({ hostname, port, mode }, timeoutMs = 4000) {
 return new Promise(resolve => {
  let socket, finished = false;
  const timer = setTimeout(() => finish('unknown'), timeoutMs);
  function finish(status) {
   if (finished) return;
   finished = true;
   clearTimeout(timer);
   socket?.close();
   resolve(status);
  }
  function socketError(error) {
   finish(error.code === 'ECONNREFUSED' ? 'refused' : 'error');
  }
  lookup(hostname).then(({ address, family }) => {
   if (finished) return;
   socket = createSocket(family === 6 ? 'udp6' : 'udp4');
   socket.once('error', socketError);
   // A connected UDP socket accepts datagrams only from this address and port.
   socket.once('message', () => finish('open'));
   socket.connect(port, address, () => {
    if (!finished) socket.send(probePacket(mode), error => { if (error) socketError(error); });
   });
  }).catch(() => finish('error'));
 });
}
