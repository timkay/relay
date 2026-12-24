import { File } from '../../../js/nicotine/file.js';
import { Storage } from '../../../js/nicotine/storage.js';
import { nativeArguments } from '../../../js/nicotine/process.js';
import { encodeText } from '../../../js/nicotine/encode-text.js';
import { utf8 } from '../../../js/nicotine/text.js';

function unixAddress(path) {
  const name = new Uint8Array(encodeText(path + '\0'));
  if (name.length > 108) return null;
  const address = new Uint8Array(110);
  new DataView(address.buffer).setUint16(0, 1, true); // AF_UNIX
  address.set(name, 2);
  return address;
}

// Quickshell supplies layer-shell on supporting compositors. GTK remains responsible for
// Relay's ordinary windows; this helper only owns the local edge strips.
export class WaylandEdges {
  constructor(app) {
    this.app = app;
    this.c = app.libc;
    this.g = Native.library('libglib-2.0.so.0');
    this.listener = this.connection = -1;
  }
  start() {
    const storage = new Storage();
    const runtime = storage.environment('XDG_RUNTIME_DIR');
    const hyprland = storage.environment('HYPRLAND_INSTANCE_SIGNATURE');
    this.cursorSocket = runtime && hyprland ? runtime + '/hypr/' + hyprland + '/.socket.sock' : null;
    const directory = `${runtime || '/tmp'}/nicotine-relay-edges-XXXXXX`;
    const template = encodeText(directory + '\0');
    const created = this.c.str.mkdtemp(template);
    if (!created) throw Error('Cannot create Relay edge helper directory');
    this.directory = created;
    this.path = `${created}/shell.qml`;
    this.socketPath = `${created}/socket`;
    storage.writeText(this.path, new File('./windows/edges-wayland.qml').text());
    const address = unixAddress(this.socketPath);
    if (!address) throw Error('Relay edge socket path is too long');
    this.listener = this.c.socket(1, 1 | 2048 | 524288, 0); // stream, nonblocking, close-on-exec
    if (this.listener < 0 || this.c.bind(this.listener, address.buffer, address.length) || this.c.listen(this.listener, 1))
      throw Error('Cannot listen for Relay edge helper');
    const args = nativeArguments(['env', 'QT_QPA_PLATFORM=wayland', `RELAY_EDGE_SOCKET=${this.socketPath}`,
      'quickshell', '--no-color', '--path', this.path]);
    const pid = new Int32Array(1);
    if (!this.g.g_spawn_async(null, args.pointers.buffer, null, 2 | 4, undefined, null, pid.buffer, null))
      throw Error('Cannot start Quickshell for Relay edge strips');
    this.pid = pid[0];
    this.deadline = Date.now() + 5000;
    this.callback = Native.callback.i32(null, () => {
      try { this.tick(); } catch (error) { this.fail(error); }
      return 1;
    });
    this.timer = this.g.g_timeout_add(20, this.callback, null);
  }
  setEdges(edges, bounds, screenName = '', sleeping = []) {
    this.bounds = bounds;
    this.state = JSON.stringify({edges, bounds, screenName, sleeping}) + '\n';
    this.edges = edges;
    this.dirty = true;
    if (!edges.length && !this.pid) return;
    if (!this.pid) {
      try { this.start(); } catch (error) { this.fail(error); }
    }
  }
  tick() {
    if (!this.pid) return;
    if (this.c.waitpid(this.pid, new Int32Array(1).buffer, 1) === this.pid) {
      this.g.void.g_spawn_close_pid(this.pid);
      this.pid = 0;
      throw Error('Quickshell edge helper exited; edge switching is unavailable');
    }
    if (this.connection < 0) {
      this.connection = this.c.accept4(this.listener, null, null, 2048 | 524288);
      if (this.connection < 0) {
        if (Date.now() > this.deadline) throw Error('Quickshell edge helper did not connect');
        return;
      }
      this.c.close(this.listener); this.listener = -1;
    }
    if (this.dirty) {
      const bytes = encodeText(this.state);
      const written = Number(this.c.i64.send(this.connection, bytes, BigInt(bytes.byteLength), 16384)); // MSG_NOSIGNAL
      if (written !== bytes.byteLength) throw Error('Cannot update Relay edge strips');
      this.dirty = false;
    }
    const buffer = new Uint8Array(1024);
    const length = Number(this.c.i64.recv(this.connection, buffer.buffer, BigInt(buffer.length), 0));
    if (length === 0) throw Error('Relay edge helper disconnected');
    if (length < 0) return;
    this.pending = (this.pending || '') + utf8(buffer.slice(0, length).buffer);
    const lines = this.pending.split('\n'); this.pending = lines.pop();
    for (const line of lines) {
      const [event, edge] = line.split(' ');
      if (this.edges.includes(edge) && !this.app.activeViewer) this.crossing(event, edge);
    }
  }
  crossing(event, edge) {
    const dwell = this.app.edgeDwell;
    if (event === 'enter') {
      dwell.enter(edge, () => {
        if (this.edges.includes(edge) && !this.app.activeViewer) this.app.pendingEdge = edge;
      });
    } else if (event === 'leave' && dwell.target != null) {
      // wl_pointer.leave identifies the old surface but carries no coordinates.
      const point = this.cursorOnLeave();
      if (point) {
        const [x, y, width, height] = this.bounds;
        dwell.leave(point.x - x, point.y - y, width, height);
      } else {
        if (dwell.activate) dwell.log?.('edge-strip-leave', {edge:dwell.target, reason:'Wayland exit position unavailable'});
        dwell.cancel();
      }
    }
  }
  cursorOnLeave() {
    if (!this.cursorSocket) return null;
    const address = unixAddress(this.cursorSocket);
    if (!address) return null;
    const fd = this.c.socket(1, 1 | 2048 | 524288, 0);
    if (fd < 0) return null;
    try {
      if (this.c.connect(fd, address.buffer, address.length)) return null;
      const query = encodeText('j/cursorpos');
      if (this.c.i64.send(fd, query, BigInt(query.byteLength), 16384) !== BigInt(query.byteLength)) return null;
      const response = new Uint8Array(256), deadline = Date.now() + 40;
      const ready = new Int32Array([fd, 1]); // pollfd, POLLIN
      let length = 0;
      while (length < response.length && Date.now() < deadline) {
        if (this.c.poll(ready.buffer, 1n, Math.max(0, deadline - Date.now())) <= 0) return null;
        const chunk = new Uint8Array(response.length - length);
        const count = Number(this.c.i64.recv(fd, chunk.buffer, BigInt(chunk.length), 0));
        if (count < 0) return null;
        if (!count) break;
        response.set(chunk.subarray(0, count), length);
        length += count;
      }
      const point = JSON.parse(utf8(response.slice(0, length).buffer));
      return Number.isFinite(point.x) && Number.isFinite(point.y) ? point : null;
    } catch {
      return null;
    } finally { this.c.close(fd); }
  }
  fail(error) {
    this.close();
    // An unavailable strip must not break the View button or its viewer.
    this.app.notify({error: error.message});
  }
  close() {
    this.app.edgeDwell.cancel();
    if (this.timer) { this.g.g_source_remove(this.timer); this.timer = 0; }
    for (const fd of [this.listener, this.connection]) if (fd >= 0) this.c.close(fd);
    this.listener = this.connection = -1;
    if (this.pid) {
      this.c.kill(this.pid, 9);
      this.c.waitpid(this.pid, new Int32Array(1).buffer, 0);
      this.g.void.g_spawn_close_pid(this.pid); this.pid = 0;
    }
    if (this.path) this.c.unlink(this.path);
    if (this.socketPath) this.c.unlink(this.socketPath);
    if (this.directory) this.c.rmdir(this.directory);
  }
}
