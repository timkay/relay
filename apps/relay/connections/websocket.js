import { WebSocketBridge as FrameworkBridge } from '../../../js/nicotine/websocket/websocket.js';
import { MediaSocket } from './media-socket.js';
import { controlFrame } from '../../../js/nicotine/websocket/websocket-frames.js';

// Relay authorizes destinations and supplies Apple datagrams and RFB diagnostics.
export class WebSocketBridge extends FrameworkBridge {
  constructor(network) {
    super(network, {
      priority: client => client.mediaKind === 'audio' || client.route?.priority === true,
      open: (route, stream) => {
        // Preserve the worker's retry decision across the browser bridge.
        const fail = stream.error;
        stream.error = (detail, retryable) => { route.retryable = retryable; fail(detail); };
        if (route.localReceive) { route.localStream = stream; route.localOpened?.(); }
        else if (route.preparedConnection) network.attachViewer(route, stream);
        else if (route.sshHost && route.backend !== 'rdp') network.openSSH(route,stream);
        else if (route.backend === 'rdp') network.openRdp(route, stream);
        else network.open(route.id, route.host, route.port, stream);
      },
      write: (route, bytes) => {
        if (route.localReceive) { route.localReceive(bytes); return; }
        const inputType = bytes.length === 8 && bytes[0] === 4 ? 'key' :
          bytes.length === 6 && bytes[0] === 5 ? 'pointer' : undefined;
        network.writeBytes(route.id, bytes, inputType);
        if (route.backend === 'apple' && bytes.length > 8192) route.writeAckPending = true;
      },
      close: route => {
        if (route.localReceive) { route.client = null; route.localStream = null; route.localClosed?.(); }
        else network.close(route.id);
      },
      media: (route, kind) => new MediaSocket(network, route, kind),
      event: (route, event) => {
        if (route.localReceive) { route.localEvent?.(event); return; }
        if (event.event === 'media-socket-error') event = {...event, event: 'apple-media-socket-error'};
        network.app.logProtocol(route, event);
      },
      failed: (route, detail) => {
        if (!route.localReceive) {
          const retryable=route.retryable ?? (route.backend !== 'rdp' && !detail.startsWith('RSA-AES login did not complete.'));
          if (retryable) network.app.tailscale?.failed(route.id,route.host);
          network.app.notify({network: {id: route.id, state: 'error', detail,retryable}});
        }
      },
    });
  }
  poll(deadline, readySocket) {
    super.poll(deadline,readySocket);
    for (const route of this.routes.values()) {
      if (!route.writeAckPending) continue;
      const channel = this.network.channels.get(route.id), client = route.client;
      if (!channel || !client || client.finishing) { route.writeAckPending = false; continue; }
      if (channel.queue.length) continue;
      route.writeAckPending = false;
      client.queue.push({data:controlFrame(1,Uint8Array.from('{"writeDrained":true}',character => character.charCodeAt(0)))});
      this.network.flush(client,Date.now() + 2);
    }
  }
  // A process-private browser channel. These endpoints have no upstream host
  // and cannot create a second VNC connection. Normal bridge acknowledgements
  // still bound native queues; crop delivery additionally uses packet ACKs.
  localChannel(id, receive, opened, closed, {priority = false, event} = {}) {
    const url = this.register({id, localReceive: receive, localOpened: opened, localClosed: closed,
      localEvent: event, priority});
    const route = this.routes.get(url.slice(url.lastIndexOf('/') + 1));
    return {url, writable: () => !!route.localStream?.writable(), send: bytes => {
      const stream = route.localStream;
      if (!stream || !stream.writable() || bytes.length > 1048576) return false;
      const buffer = new ArrayBuffer(bytes.length + 10);
      new Uint8Array(buffer, 10).set(bytes);
      stream.receive(buffer, bytes.length);
      return true;
    }, close: () => this.close(id)};
  }
}
