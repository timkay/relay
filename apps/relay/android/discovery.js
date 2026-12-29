import { Java } from '../../../js/jni/java.js';
import { File } from '../../../js/nicotine/file.js';
import { Worker } from '../../../js/nicotine/android/worker.js';
import { utf8 } from '../../../js/nicotine/text.js';
import { mainExecutor } from '../../../js/nicotine/android/main-executor.js';

const Context = Java.type('android/content/Context');
const NsdManager = Java.type('android/net/nsd/NsdManager');
const NsdServiceInfo = Java.type('android/net/nsd/NsdServiceInfo');
const InetAddress = Java.type('java/net/InetAddress');
const Inet4Address = Java.type('java/net/Inet4Address');
const NetworkInterface = Java.type('java/net/NetworkInterface');
const SocketChannel = Java.type('java/nio/channels/SocketChannel');
const InetSocketAddress = Java.type('java/net/InetSocketAddress');
const ByteBuffer = Java.type('java/nio/ByteBuffer');
const MapType = Java.type('java/util/Map');
const ClassType = Java.type('java/lang/Class');

const PROTOCOL_DNS_SD = 1;
const SERVICE_TYPES = ['_rfb._tcp.', '_rdp._tcp.'];
// New Android overloads dispatch directly to our executor. Older overloads
// call from a system thread, so the bridge must enqueue each void callback.
function listenerFor(name, executor, direct, handlers) {
  if (direct) return Java.proxy([name], (method, ...args) => handlers[method](...args));
  let object = Java.subclassAsync(name, executor, handlers);
  return {object, close() { if (object) Java.release(object); object = null; }};
}

const cancelledWorkers = new Set();
function reapCancelledWorkers() {
  for (const worker of cancelledWorkers) {
    try { if (worker.poll() === undefined) continue; }
    catch (_) { /* Cancelled workers normally finish with an error. */ }
    cancelledWorkers.delete(worker);
  }
}

export function isLocalAddress(host) {
  const text = String(host || '');
  if (!/^[0-9.]+$/.test(text)) return false;
  let address, iface;
  try {
    address = InetAddress.staticMethod('getByName', '(Ljava/lang/String;)Ljava/net/InetAddress;')(text);
    if (InetAddress.method('isLoopbackAddress', '()Z')(address)) return true;
    iface = NetworkInterface.staticMethod('getByInetAddress', '(Ljava/net/InetAddress;)Ljava/net/NetworkInterface;')(address);
    return iface !== null;
  } catch (_) {
    return false;
  } finally {
    if (iface) Java.release(iface);
    if (address) Java.release(address);
  }
}

function readAttribute(attributes, key) {
  const raw = MapType.method('get', '(Ljava/lang/Object;)Ljava/lang/Object;')(attributes, key);
  if (!raw) return '';
  try {
    const bytes = Java.elements('[B', raw);
    return utf8(Uint8Array.from(bytes, v => v & 255));
  } finally {
    Java.release(raw);
  }
}

/** Pure-JS Android discovery, nonblocking RFB banner probe, and worker DNS. */
export class HostDiscovery {
  constructor(activity) {
    this.activity = activity;
    this.sdk = Java.type('android/os/Build$VERSION').staticField('SDK_INT', 'I')();
    this.manager = Context.method('getSystemService', '(Ljava/lang/String;)Ljava/lang/Object;')(activity, 'servicediscovery');
    this.executor = mainExecutor(activity, this.sdk);
    this.listeners = [];
    this.events = [];
    this.pending = [];
    this.probes = [];
    this.dnsWorkers = [];
    this.activeResolver = null;
    this.resolving = false;
    this.closed = false;
  }

  emit(event) {
    if (this.closed) return;
    if (this.events.length >= 512) this.events.shift();
    this.events.push(event);
  }

  start() {
    if (this.listeners.length || this.closed || !this.manager) return;
    const discover33 = this.sdk >= 33
      ? NsdManager.method('discoverServices', '(Ljava/lang/String;ILandroid/net/Network;Ljava/util/concurrent/Executor;Landroid/net/nsd/NsdManager$DiscoveryListener;)V')
      : null;
    const discoverLegacy = this.sdk < 33
      ? NsdManager.method('discoverServices', '(Ljava/lang/String;ILandroid/net/nsd/NsdManager$DiscoveryListener;)V')
      : null;

    for (const type of SERVICE_TYPES) {
      const listener = listenerFor('android/net/nsd/NsdManager$DiscoveryListener', this.executor, !!discover33, {
        onDiscoveryStarted() {},
        onDiscoveryStopped() {},
        onStartDiscoveryFailed: (_, code) => this.emit({error:'Discovery could not start (' + code + ')'}),
        onStopDiscoveryFailed: (_, code) => this.emit({error:'Discovery could not stop (' + code + ')'}),
        onServiceFound: info => {
          if (!info) return;
          if (this.closed || this.pending.length >= 256) { Java.release(info); return; }
          this.pending.push(info);
          this.next();
        },
        onServiceLost: info => {
          try {
            if (!info || this.closed) return;
            const name = NsdServiceInfo.method('getServiceName', '()Ljava/lang/String;')(info);
            const stype = NsdServiceInfo.method('getServiceType', '()Ljava/lang/String;')(info);
            this.emit({ lost: name + '|' + stype });
          } catch (error) {
            this.emit({ error: error.message });
          } finally {
            if (info) Java.release(info);
          }
        },
      });
      this.listeners.push(listener);
      if (discover33) discover33(this.manager, type, PROTOCOL_DNS_SD, null, this.executor, listener.object);
      else discoverLegacy(this.manager, type, PROTOCOL_DNS_SD, listener.object);
    }
  }

  next() {
    if (this.closed || this.resolving || !this.pending.length || !this.manager) return;
    this.resolving = true;
    const target = this.pending.shift();
    const finish = (listener) => {
      if (this.activeResolver === listener) this.activeResolver = null;
      listener.close();
      this.resolving = false;
      this.next();
    };
    const handler = (method, ...args) => {
      const info = args[0];
      if (method === 'onServiceResolved' && info && !this.closed) {
        let hostAddr, attributes;
        try {
          hostAddr = NsdServiceInfo.method('getHost', '()Ljava/net/InetAddress;')(info);
          if (hostAddr && ClassType.method('isInstance', '(Ljava/lang/Object;)Z')(Inet4Address.reference, hostAddr)) {
            const name = NsdServiceInfo.method('getServiceName', '()Ljava/lang/String;')(info);
            const stype = NsdServiceInfo.method('getServiceType', '()Ljava/lang/String;')(info);
            const address = InetAddress.method('getHostAddress', '()Ljava/lang/String;')(hostAddr);
            const port = NsdServiceInfo.method('getPort', '()I')(info);
            let protocol = stype.includes('_rdp') ? 'rdp' : 'vnc';
            attributes = NsdServiceInfo.method('getAttributes', '()Ljava/util/Map;')(info);
            if (attributes) {
              const connection = readAttribute(attributes, 'connection');
              const profile = readAttribute(attributes, 'profile');
              if (connection === 'apple' || profile === 'relay-android') protocol = 'apple';
            }
            const event = {
              discovered: true,
              service: name + '|' + stype,
              name,
              host: address,
              address,
              port,
              backend: protocol,
            };
            this.emit(event);
            if (protocol === 'vnc' && !this.closed) this.probeBackend(event, address, port);
          }
        } catch (error) {
          this.emit({ error: error.message });
        } finally {
          if (attributes) Java.release(attributes);
          if (hostAddr) Java.release(hostAddr);
          Java.release(info);
          finish(listener);
        }
      } else {
        if (info) Java.release(info);
        finish(listener);
      }
    };

    const listener = listenerFor('android/net/nsd/NsdManager$ResolveListener', this.executor, this.sdk >= 33, {
      onResolveFailed: info => handler('onResolveFailed', info),
      onServiceResolved: info => handler('onServiceResolved', info),
    });
    this.activeResolver = listener;
    try {
      if (this.sdk >= 33) {
        NsdManager.method('resolveService', '(Landroid/net/nsd/NsdServiceInfo;Ljava/util/concurrent/Executor;Landroid/net/nsd/NsdManager$ResolveListener;)V')(
          this.manager, target, this.executor, listener.object);
      } else {
        NsdManager.method('resolveService', '(Landroid/net/nsd/NsdServiceInfo;Landroid/net/nsd/NsdManager$ResolveListener;)V')(
          this.manager, target, listener.object);
      }
    } catch (_) {
      finish(listener);
    } finally {
      Java.release(target);
    }
  }

  probeBackend(event, address, port) {
    if (this.closed || this.probes.length >= 16) return;
    let channel, sockAddr, buffer;
    try {
      channel = SocketChannel.staticMethod('open', '()Ljava/nio/channels/SocketChannel;')();
      SocketChannel.method('configureBlocking', '(Z)Ljava/nio/channels/SelectableChannel;')(channel, false);
      sockAddr = InetSocketAddress.constructor('(Ljava/lang/String;I)V')(address, port);
      const connected = SocketChannel.method('connect', '(Ljava/net/SocketAddress;)Z')(channel, sockAddr);
      buffer = ByteBuffer.staticMethod('allocate', '(I)Ljava/nio/ByteBuffer;')(12);
      this.probes.push({ event, channel, buffer, connected, deadline: Date.now() + 1000 });
      channel = null;
      buffer = null;
    } catch (_) {
      // Keep the discovered VNC service when probing is unavailable.
    } finally {
      if (sockAddr) Java.release(sockAddr);
      if (buffer) Java.release(buffer);
      if (channel) {
        try { SocketChannel.method('close', '()V')(channel); } catch (_) {}
        Java.release(channel);
      }
    }
  }

  pollProbes() {
    const now = Date.now();
    const keep = [];
    for (const probe of this.probes) {
      let done = false;
      try {
        if (now >= probe.deadline) {
          done = true;
        } else {
          if (!probe.connected) probe.connected = SocketChannel.method('finishConnect', '()Z')(probe.channel);
          if (probe.connected) {
            const count = SocketChannel.method('read', '(Ljava/nio/ByteBuffer;)I')(probe.channel, probe.buffer);
            if (count < 0) {
              done = true;
            } else if (ByteBuffer.method('position', '()I')(probe.buffer) >= 12) {
              done = true;
              const arr = ByteBuffer.method('array', '()[B')(probe.buffer);
              try {
                const bytes = Java.elements('[B', arr);
                const banner = String.fromCharCode(...bytes.slice(0, 12).map(b => b & 255));
                if (banner === 'RFB 003.889\n') this.emit({ ...probe.event, backend: 'apple' });
              } finally {
                Java.release(arr);
              }
            }
          }
        }
      } catch (_) {
        done = true;
      }
      if (done) {
        try { SocketChannel.method('close', '()V')(probe.channel); } catch (_) {}
        Java.release(probe.channel);
        Java.release(probe.buffer);
      } else {
        keep.push(probe);
      }
    }
    this.probes = keep;
  }

  resolve(id, hostname) {
    if (this.closed) return;
    reapCancelledWorkers();
    if (globalThis.nicotine?.packaged) {
      const modules = File.directory().components?.['apps/relay/android/resource.json']?.worker_modules;
      const worker = new Worker('apps/relay/android/dns-worker.js', { id, hostname }, [], modules);
      this.dnsWorkers.push({ id, hostname, worker });
      return;
    }
    // Unpackaged/test fallback
    let array, addresses;
    try {
      array = InetAddress.staticMethod('getAllByName', '(Ljava/lang/String;)[Ljava/net/InetAddress;')(hostname);
      addresses = Java.elements('[Ljava/net/InetAddress;', array);
      const isInstance = ClassType.method('isInstance', '(Ljava/lang/Object;)Z');
      for (const addr of addresses) {
        if (isInstance(Inet4Address.reference, addr)) {
          this.emit({ resolved: id, address: InetAddress.method('getHostAddress', '()Ljava/lang/String;')(addr) });
          return;
        }
      }
      this.emit({ resolved: id, error: 'No IPv4 address found' });
    } catch (_) {
      this.emit({ resolved: id, error: 'Cannot resolve ' + hostname });
    } finally {
      if (addresses) for (const addr of addresses) Java.release(addr);
      if (array) Java.release(array);
    }
  }

  pollDns() {
    reapCancelledWorkers();
    const keep = [];
    for (const item of this.dnsWorkers) {
      try {
        const result = item.worker.poll();
        if (result === undefined) { keep.push(item); continue; }
        this.emit(result);
      } catch (_) {
        this.emit({ resolved: item.id, error: 'Cannot resolve ' + item.hostname });
      }
    }
    this.dnsWorkers = keep;
  }

  drain() {
    if (!this.closed) {
      this.pollProbes();
      this.pollDns();
    }
    return this.events.splice(0);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    const stop = this.manager
      ? NsdManager.method('stopServiceDiscovery', '(Landroid/net/nsd/NsdManager$DiscoveryListener;)V')
      : null;
    for (const listener of this.listeners.splice(0)) {
      try { stop?.(this.manager, listener.object); } catch (_) {}
      listener.close();
    }
    if (this.activeResolver) {
      this.activeResolver.close();
      this.activeResolver = null;
    }
    for (const info of this.pending.splice(0)) Java.release(info);
    for (const probe of this.probes.splice(0)) {
      try { SocketChannel.method('close', '()V')(probe.channel); } catch (_) {}
      Java.release(probe.channel);
      Java.release(probe.buffer);
    }
    for (const item of this.dnsWorkers.splice(0)) {
      item.worker.cancel();
      cancelledWorkers.add(item.worker);
    }
    this.events.length = 0;
    if (this.executor) { Java.release(this.executor); this.executor = null; }
    if (this.manager) { Java.release(this.manager); this.manager = null; }
  }
}
