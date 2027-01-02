import '../remote/apple/audio-timing.js';
import { ReceiveTimestamp } from '../../../js/nicotine/lan/receive-timestamp.js';

const batchTarget = 24 * 1024;
const datagramCapacity = 65536;

// Apple media uses the saved TCP destination's UDP ports P and P+1. Each
// connected UDP socket filters other senders in the OS, before SRTP validation.
export class MediaSocket {
  constructor(network, route, kind) {
    this.network = network; this.route = route; this.kind = kind;
    if (kind === 'video') {
      // Reserve room for a full UDP datagram even at the end of a batch.
      this.messageCapacity = batchTarget + 2 + datagramCapacity;
      this.messagesPerPoll = 4;
    }
    if (kind === 'audio') this.timing = new globalThis.RelayAudioTiming();
    const control = network.channels.get(route.id);
    if (!control || control.connecting || route.backend !== 'apple') throw Error('Apple control connection is not ready');
    const port = route.port + (kind === 'video' ? 1 : 0);
    if (port > 65535) throw Error('Invalid Apple media port');
    this.forward = control.forward;
    this.socket = this.forward ? this.forward.media[port - route.port].socket : network.socket(2);
    try {
      // A 4K intra frame arrives as a short burst. Let the OS absorb it while
      // the GUI services other sockets; this is a receive buffer, not a frame.
      const capacity = new Int32Array([4 * 1024 * 1024]);
      network.api.setsockopt(this.socket, network.windows || network.mac ? 65535 : 1,
        network.windows || network.mac ? 0x1002 : 8, capacity.buffer, 4);
      if (this.forward) return this.setPerformanceLogging(globalThis.RelayDiagnostics?.enabled === true);
      const local = new ArrayBuffer(16), length = new Uint32Array([16]);
      if (network.api.getsockname(control.socket, local, length.buffer)) throw Error('Cannot find local media interface');
      new DataView(local).setUint16(2, port);
      // Multiple phones advertise the same media ports. Connected UDP sockets
      // share the local port and the OS routes each peer's datagrams separately.
      const reuse = new Int32Array([1]);
      if (network.api.setsockopt(this.socket, network.windows || network.mac ? 65535 : 1,
          network.windows || network.mac ? 4 : 2, reuse.buffer, 4))
        throw Error('Cannot share Apple media port');
      if (network.api.bind(this.socket, local, 16)) throw Error('Apple media port is already in use');
      if (network.api.connect(this.socket, network.address(route.host, port, 2), 16)) throw Error('Cannot connect Apple media socket');
      this.setPerformanceLogging(globalThis.RelayDiagnostics?.enabled === true);
    } catch (error) { this.close(); throw error; }
  }
  setPerformanceLogging(enabled) {
    if (!this.timing || !ReceiveTimestamp) return;
    try {
      if (enabled && !this.timestamp) this.timestamp = new ReceiveTimestamp(this.network, this.socket);
      if (!enabled && this.timestamp) { this.timestamp.close(); this.timestamp = null; }
    } catch (error) {
      this.network.app.logProtocol(this.route, {event: 'apple-audio-kernel-timestamp-unavailable', reason: error.message});
    }
  }
  refused(error) {
    // Connected UDP can report an ICMP port-unreachable while the peer
    // restarts its media endpoint. The control connection determines whether
    // the session itself has ended; video recovery retains its own timeout.
    return error === (this.network.windows ? 10054 : this.network.mac ? 61 : 111);
  }
  receive(buffer, deadline) {
    if (this.kind !== 'video') return this.readDatagram(buffer, 10);
    // Drain only packets already available. A sparse desktop update must
    // never wait for more packets to fill the local WebSocket message.
    const view = new DataView(buffer);
    let used = 0;
    for (let i = 0; i < 16 && used < batchTarget; i++) {
      if (i && Date.now() >= deadline) break;
      const length = this.readDatagram(buffer, 10 + used + 2);
      if (length < 0) return used || -1;
      if (!length) continue;
      view.setUint16(10 + used, length);
      used += length + 2;
    }
    return used;
  }
  readDatagram(buffer, offset) {
    let length;
    try {
      length = this.timestamp ? this.timestamp.receive(buffer, datagramCapacity, offset)
        : this.network.receive(this.socket, buffer, datagramCapacity, offset);
    } catch (error) {
      const match = /^Network read failed \(socket error (\d+)\)$/.exec(error.message);
      if (match && this.refused(Number(match[1]))) {
        this.socketError('receive', Number(match[1]));
        return -1;
      }
      throw error;
    }
    if (length > 0) this.socketError('receive', 0);
    if (length > 0 && this.timing) {
      const bytes = new Uint8Array(buffer, offset, length);
      const control = bytes.length >= 2 && bytes[1] >= 192 && bytes[1] <= 223;
      if (!control) {
        this.timing.gap('udpReadGap'); this.timing.count('rtpPackets');
        this.timestamp?.observe(this.timing);
      }
      const summary = this.timing.take();
      if (summary) this.network.app.logProtocol(this.route,
        {event: 'apple-audio-udp-timing', reason: JSON.stringify(summary)});
    }
    return length;
  }
  socketError(operation, error) {
    const field = operation + 'Error';
    if ((this[field] || 0) === error) return;
    this[field] = error;
    const port = this.route.port + (this.kind === 'video' ? 1 : 0);
    this.network.app.logProtocol(this.route, {event:'apple-media-socket-status',
      reason:`${this.kind} UDP ${operation} ${error ? 'socket error ' + error : 'accepted again'} at ${this.route.host}:${port}`});
  }
  send(bytes) {
    if (!bytes.length || bytes.length > 2048) throw Error('Invalid media feedback length');
    const network = this.network;
    const result = Number((network.windows ? network.api : network.api.i64).send(this.socket,
      bytes.buffer, network.windows ? bytes.length : BigInt(bytes.length), 0));
    if (result < 0) {
      const error = network.error();
      if (!network.pending(error)) {
        this.socketError('send', error);
        if (!this.refused(error)) throw Error('Media feedback write failed');
      }
    } else this.socketError('send', 0);
  }
  close() { if (this.socket !== undefined) { if (!this.forward) this.network.closeSocket(this.socket); else this.network.events?.remove(this.socket); this.socket = undefined; } }
}
