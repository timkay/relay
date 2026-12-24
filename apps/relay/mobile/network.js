import { NativeSockets } from '../../../js/nicotine/websocket/native-sockets.js';
import { WebSocketBridge } from '../connections/websocket.js';

// The platform UI event loop owns these nonblocking sockets. Discovery/resolution must
// supply numeric addresses before opening a connection; DNS never blocks the UI.
// Browser pages retain the desktop RFB/Apple parsers and binary WebSocket bridge.
export class Network extends NativeSockets {
  constructor(app) {
    super(socket => this.poll(socket));
    this.app = app;
    this.channels = new Map();
    this.bridge = new WebSocketBridge(this);
    this.watchSockets();
  }

  address(host, port) {
    const parts = typeof host === 'string' && /^(?:\d{1,3}\.){3}\d{1,3}$/.test(host)
      ? host.split('.').map(Number) : [];
    if (parts.length !== 4 || parts.some(part => part > 255))
      throw Error('Resolve the host address before connecting');
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid port');
    const address = new ArrayBuffer(16), view = new DataView(address);
    if (this.mac) { view.setUint8(0, 16); view.setUint8(1, 2); } // Darwin sin_len, AF_INET
    else view.setUint16(0, 2, true); // Android AF_INET
    view.setUint16(2, port);
    new Uint8Array(address, 4, 4).set(parts);
    return address;
  }

  viewerURL(computer, password) {
    if (this.closed) throw Error('Relay networking is closed');
    const backend = computer.backend || computer.protocol || 'vnc';
    if (!['vnc', 'apple'].includes(backend)) throw Error('This protocol is not available on mobile yet');
    const host = computer.address || computer.host;
    const port = Number(computer.port || 5900);
    this.address(host, port);
    return this.bridge.register({...computer, backend, host, port});
  }

  interrupted(error) { return error === 4; }

  configureSocket(socket, kind) {
    super.configureSocket(socket, kind);
    if (this.api.fcntl.variadic(2)(socket, 2, 1) !== 0) { // F_SETFD, FD_CLOEXEC
      this.closeSocket(socket);
      throw Error('Cannot prevent socket inheritance');
    }
  }

  open(id, host, port, stream) {
    if (this.closed) throw Error('Relay networking is closed');
    const address = this.address(host, port);
    this.close(id);
    const socket = this.socket(1);
    try {
      const result = this.api.connect(socket, address, 16);
      if (result) {
        const error = this.error();
        if (!this.pending(error) && !this.interrupted(error)) throw Error('Cannot connect to ' + host + ':' + port);
      }
      this.channels.set(id, {socket, host, port, stream, connecting: !!result,
        deadline: Date.now() + 10000, queue: []});
      if (!result) stream.connected();
      this.watchSockets();
    } catch (error) {
      this.channels.delete(id);
      this.closeSocket(socket);
      throw error;
    }
  }

  writeBytes(id, bytes) {
    const channel = this.channels.get(id);
    if (!channel) throw Error('Connection is closed');
    const queued = channel.queue.reduce((size, item) => size + item.data.length - (item.offset || 0), 0);
    if (queued + bytes.length > 1048576) throw Error('Outgoing network queue is full');
    if (!bytes.length) return;
    // The WebSocket frame parser owns/reuses its input; keep this write's bytes
    // until a nonblocking send has consumed the complete packet.
    channel.queue.push({data: bytes.slice()});
    if (!channel.connecting) this.flush(channel, Date.now() + 2);
    this.watchSockets();
  }

  watchSockets() {
    if (this.closed) return;
    this.bridge?.watch();
    for (const channel of this.channels?.values() || []) {
      this.events.watch(channel.socket,
        !channel.connecting && channel.stream.writable(),
        channel.connecting || channel.queue.length > 0);
    }
  }

  poll(readySocket) {
    if (this.closed || this.polling) return;
    this.polling = true;
    try {
      const deadline = Date.now() + 8;
      this.bridge.poll(deadline, readySocket);
      const entries = [...this.channels];
      const start = (this.pollIndex || 0) % Math.max(entries.length, 1);
      for (let i = 0; i < entries.length; i++) {
        if (i && Date.now() >= deadline) break;
        const position = (start + i) % entries.length;
        const [id, channel] = entries[position];
        if (this.channels.get(id) !== channel) continue;
        // Expiry is checked even when a different descriptor caused the wake.
        if (readySocket !== undefined && channel.socket !== readySocket &&
            !(channel.connecting && Date.now() > channel.deadline)) continue;
        this.pollIndex = position + 1;
        try {
          if (channel.connecting) {
            if (Date.now() > channel.deadline) throw Error('No TCP response from ' + channel.host + ':' + channel.port);
            if (!this.ready(channel.socket)) continue;
            const error = new Int32Array(1), length = new Uint32Array([4]);
            if (this.api.getsockopt(channel.socket, this.mac ? 65535 : 1, this.mac ? 0x1007 : 4, error.buffer, length.buffer) || error[0])
              throw Error('Connection refused');
            channel.connecting = false;
            channel.stream.connected();
          }
          this.flush(channel, deadline);
          for (let count = 0; count < 16 && Date.now() < deadline && channel.stream.writable(); count++) {
            // The shared bridge prepends its frame header without copying the
            // payload. Ownership passes to it after each successful read.
            const buffer = new ArrayBuffer(65546);
            const length = this.receive(channel.socket, buffer, 65536, 10);
            if (length < 0) break;
            if (!length) throw Error('Remote computer disconnected');
            channel.stream.receive(buffer, length);
          }
        } catch (error) {
          this.close(id);
          channel.stream.error(error.message);
        }
      }
    } finally {
      this.polling = false;
      this.watchSockets();
    }
  }

  // The shared bridge calls close when its client ends. Explicit app disconnects
  // use disconnect so its capability URL and UDP media clients are removed too.
  close(id) {
    const channel = this.channels.get(id);
    this.channels.delete(id);
    if (channel) this.closeSocket(channel.socket);
  }

  disconnect(id) {
    this.bridge.close(id);
    this.close(id);
    this.watchSockets();
  }

  shutdown() {
    if (this.closed) return;
    this.closed = true;
    this.events.close();
    this.bridge.shutdown();
    for (const id of [...this.channels.keys()]) this.close(id);
  }
}
