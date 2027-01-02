import { discoverProfiles, sshRoute } from './ssh.js';
import { interfaces as localInterfaces } from '../../../js/nicotine/lan/adapter.js';
import { neighbors } from '../../../js/network/neighbors/neighbors.js';
import { nameQuery, nameReply } from './discovery-names.js';
import { scanAddresses, vncReply, vncBackend } from './lan-discovery.js';
import { Adapter as ResolverAdapter } from '../../../js/network/adapter/adapter.js';
import { PollLoop } from '../../../js/network/poll-loop.js';
import { wsProbe, wsComputers, rdpProbe, rdpReply } from './ws-discovery.js';
import { RdpProcess } from '../rdp/process.js';
import { JavascriptRdp, JavascriptRdpProbe } from '../rdp/javascript/transport.js';
import { base64, decodeBase64Quartets } from '../../../js/base64.js';
import { NativeSockets } from '../../../js/nicotine/websocket/native-sockets.js';
import { WebSocketBridge } from './websocket.js';

// Nonblocking TCP and unicast-response mDNS, using the operating system sockets.
// All protocol and desktop policy remains in Relay's shared browser source.
export class Network extends NativeSockets {
  constructor(app) {
    super(app.guarded(socket => this.poll(socket)));
    this.app = app;
    this.channels = new Map();
  }

  configureSocket(socket, kind) {
    super.configureSocket(socket, kind);
    // Browser and decoder subprocesses must not keep Relay's connections alive
    // after a reconnect. This also covers sockets accepted by the local bridge.
    const failed = this.windows
      ? !Native.library('kernel32.dll').SetHandleInformation(socket, 1, 0)
      : this.api.fcntl.variadic(2)(socket, 2, 1) !== 0; // F_SETFD, FD_CLOEXEC
    if (failed) {
      this.closeSocket(socket);
      throw Error('Cannot prevent socket inheritance');
    }
  }

  neighborMac(address) {
    // These are cached, directly attached IPv4 neighbors, never a router's MAC
    // substituted for a routed destination. No DNS or active ARP requests.
    if (Date.now() >= (this.nextNeighborRead || 0)) {
      this.nextNeighborRead = Date.now() + 1000;
      try { this.neighborTable = neighbors(this); }
      catch (_) { this.neighborTable = new Map(); }
    }
    return this.neighborTable?.get(address) || '';
  }

  openSSH(computer, stream) {
    const route = sshRoute(this,computer);
    if (computer.backend === 'apple' && !route.media && computer.encodings?.apple !== 'Zlib')
      throw Error(route.mediaError || 'Configure an IPv4 media destination and SSH tunnel for Apple streaming');
    this.open(computer.id,route.host,route.port,stream);
    const channel = this.channels.get(computer.id);
    channel.host = computer.host;
    channel.port = computer.port;
    channel.forward = route;
  }
  connectViewer(computer, ready) {
    const {host,port} = computer.sshHost ? computer : this.app.tailscale?.endpoint(computer) || computer;
    this.connectionOrigins ??= new Map();
    this.connectionOrigins.set(computer.id,computer.host);
    this.app.logProtocol?.(computer,{event:'connection-attempt',reason:host+':'+port});
    // Leave the server greeting in the socket until the viewer attaches.
    const stream = {
      awaitingViewer: true,
      writable: () => false,
      connected: ready,
      error: (detail, retryable = true) => this.app.notify({network: {
        id: computer.id, state: 'error', detail, retryable}}),
    };
    if (computer.sshHost && computer.backend !== 'rdp') this.openSSH(computer,stream);
    else if (computer.backend === 'rdp') this.openRdp({...computer, host, port, rdpPassword: computer.password}, stream);
    else this.open(computer.id, host, port, stream);
  }
  attachViewer(route, stream) {
    const channel = this.channels.get(route.id);
    if (!channel?.stream?.awaitingViewer || channel.connecting || channel.host !== route.host)
      throw Error('The prepared remote connection is no longer available');
    channel.stream = stream;
    if (channel.rdp) channel.rdp.stream = stream;
    stream.connected();
    this.watchSockets();
  }
  viewerShell() {
    this.bridge ??= new WebSocketBridge(this);
    return this.bridge.localChannel(Symbol('viewer window'), () => { throw Error('Window route has no remote transport'); });
  }
  rdpAuthenticated(route, fingerprint) {
    const computer = this.app.computers.find(item => item.id === route.id);
    const identity = globalThis.RelayComputerIdentity;
    if (computer?.backend !== 'rdp' || computer.host !== route.originalHost || computer.port !== route.originalPort ||
        !identity.rdpFingerprints(computer, computer.host).includes(fingerprint)) return;
    const serverKey = {host:computer.host, port:computer.port, fingerprint};
    identity.rememberRdpKey(computer, serverKey);
    computer.identity = {...computer.identity, fingerprint};
    this.app.notify({remoteServerKey:{id:computer.id, serverKey}});
  }
  viewerURL(computer, password) {
    this.bridge ??= new WebSocketBridge(this);
    this.connectionOrigins ??= new Map();
    this.connectionOrigins.set(computer.id,computer.host);
    const prepared = this.channels.get(computer.id);
    const endpoint=prepared?.stream?.awaitingViewer ? prepared : computer.sshHost ? computer : this.app.tailscale?.endpoint(computer) || computer;
    const {host,port}=endpoint;
    // Bind the approved host keys to this attempt's actual transport route.
    let serverKey;
    if (computer.backend === 'rdp') serverKey = globalThis.RelayComputerIdentity.rdpServerKey(computer, endpoint);
    else if (computer.serverKey?.host === computer.host && computer.serverKey.port === computer.port)
      serverKey = {...computer.serverKey, host, port};
    computer = {...computer, originalHost:computer.host, originalPort:computer.port, host, port, serverKey, preparedConnection:Boolean(prepared?.stream?.awaitingViewer)};
    if (computer.backend === 'rdp' && computer.encodings?.rdp === 'JavaScript') {
      this.javascriptRdp ??= new Map();
      this.javascriptRdp.get(computer.id)?.close();
      if (computer.sshHost) {
        const route = sshRoute(this,computer);
        computer = {...computer,host:route.host,port:route.port,
          serverKey:globalThis.RelayComputerIdentity.rdpServerKey(computer,route)};
      }
      const client = new JavascriptRdp(this,computer,password);
      this.javascriptRdp.set(computer.id,client);
      return client.url;
    }
    return this.bridge.register(computer.backend === 'rdp' ? {...computer, rdpPassword:password} : computer);
  }
  watchSockets() {
    if (this.closed) return;
    this.bridge?.watch();
    for (const channel of this.channels.values()) {
      if (channel.socketClosed) continue;
      if (channel.rdp) this.events.watch(channel.rdp.control, true, channel.rdp.commands.queue.length > 0);
      this.events.watch(channel.socket, !channel.connecting && (channel.ssh?.ready === false || !channel.stream || channel.stream.writable()), channel.connecting || !!channel.queue.length);
    }
  }

  resolve(id, host, port, stream, done) {
    this.close(id);
    if (typeof host !== 'string' || !host || host.length > 253 || /[\s\0,]/.test(host)) throw Error('Invalid host');
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid port');
    if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(host)) return done(this.address(host, port, 1));
    this.lookupLoop ??= new PollLoop(new ResolverAdapter());
    const lookup = this.lookupLoop.startResolve(host, String(port), 1);
    // Until DNS completes there is no descriptor for the socket watcher.
    const channel = {host, port, stream, socketClosed:true, connecting:true, queue:[], lookup, done, deadline:Date.now() + 10000};
    this.channels.set(id, channel);
    lookup.promise.then(addresses => {
      channel.address = addresses.find(entry => entry.family === 2)?.address;
      if (!channel.address) channel.lookupError = Error('No IPv4 address for ' + host);
    }, error => { channel.lookupError = error; });
  }
  open(id, host, port, stream = null) {
    this.resolve(id,host,port,stream,address => this.openAddress(id,host,port,stream,address));
  }
  openAddress(id, host, port, stream, address) {
    // Report the destination we just resolved, including when TCP subsequently
    // fails. The UI keeps this numeric address separate from the saved hostname.
    if (!id.startsWith('service-probe:') && !this.app.computers?.some(item=>item.id===id && item.sshHost))
      this.app.send({remoteAddress: {id, host:this.connectionOrigins?.get(id)||host,
        address: [...new Uint8Array(address, 4, 4)].join('.')}});
    const socket = this.socket(1);
    const result = this.api.connect(socket, address, 16);
    if (result && !this.pending(this.error())) {
      this.closeSocket(socket); this.app.tailscale?.failed(id,host,port);
      throw Error('Cannot connect to ' + host + ':' + port);
    }
    this.channels.set(id, {socket, host, port, connecting: !!result, deadline: Date.now() + 10000, queue: [], stream});
    this.watchSockets();
    if (!result) {
      stream?.connected();
      if (!id.startsWith('service-probe:')) this.app.send({network: {id, state: 'connected'}});
    }
  }
  setRdpVideoVisible(id, visible) {
    if (typeof visible !== 'boolean') throw Error('Invalid RDP video visibility');
    this.rdpVideoVisibility ||= new Map();
    this.rdpVideoVisibility.set(id,visible);
    this.channels.get(id)?.rdp?.setVideoVisible(visible);
  }
  setRdpDesktopSize(id, width, height) {
    if (![width,height].every(value=>Number.isInteger(value) && value>=200 && value<=8192))
      throw Error('Invalid RDP desktop size');
    if (this.javascriptRdp?.has(id)) this.javascriptRdp.get(id).setDesktopSize(width,height);
    else this.channels.get(id)?.rdp?.setDesktopSize(width,height);
  }
  openRdp(route, stream) {
    if (route.sshHost) {
      const {host,port} = sshRoute(this,route);
      this.close(route.id);
      const serverKey = globalThis.RelayComputerIdentity.rdpServerKey(route,{host,port});
      const rdp = new RdpProcess(this,{...route,host,port,serverKey},stream);
      this.channels.set(route.id,{socket:rdp.socket,host:route.host,port:route.port,queue:[],stream,rdp});
      rdp.registered = true;
      if (!stream.awaitingViewer) stream.connected();
      this.watchSockets();
      return;
    }
    this.resolve(route.id,route.host,route.port,stream,address => this.openRdpAddress(route,stream,address));
  }
  probeRdpCertificate(host, port, done, useJavascript = false) {
    const id = 'rdp-certificate-check';
    if (useJavascript) {
      this.close(id);
      this.javascriptRdp ??= new Map();
      this.javascriptRdp.set(id, new JavascriptRdpProbe(host,port,done));
      return;
    }
    const stream = {writable:() => false, error: detail => done({detail})};
    this.resolve(id, host, port, stream, address => {
      const route = {id,host:[...new Uint8Array(address,4,4)].join('.'),port,certificateProbe:true};
      const rdp = new RdpProcess(this, route, stream);
      this.channels.set(id, {socket:rdp.socket,host,port,queue:[],stream,rdp,certificateDone:done});
      rdp.registered = true;
      this.watchSockets();
    });
  }
  openRdpAddress(route, stream, address) {
    this.app.send({remoteAddress: {id:route.id, host:route.host, address:[...new Uint8Array(address,4,4)].join('.')}});
    const rdp = new RdpProcess(this, {...route,host:[...new Uint8Array(address,4,4)].join('.')}, stream);
    this.channels.set(route.id, {socket:rdp.socket, host:route.host, port:route.port, queue:[], stream, rdp});
    rdp.registered = true;
    if (!stream.awaitingViewer) stream.connected();
    this.watchSockets();
  }
  localAddress() {
    let socket;
    try {
      // UDP connect selects the LAN interface without sending any packet.
      socket = this.socket(2);
      if (this.api.connect(socket, this.address('224.0.0.251', 5353, 2), 16)) return '';
      const address = new Uint8Array(16), length = new Uint32Array([16]);
      if (this.api.getsockname(socket, address.buffer, length.buffer)) return '';
      const ip = [...address.slice(4, 8)].join('.');
      return ip === '0.0.0.0' ? '' : ip;
    } catch (_) { return ''; }
    finally { if (socket !== undefined) this.closeSocket(socket); }
  }
  discover(id = 'discovery') {
    const interfaces = localInterfaces(this);
    this.ownAddresses = new Set(interfaces.map(item => item.address));
    this.openDiscoverySockets(id, '224.0.0.251', 5353, interfaces);
    this.watchSockets();
    if (id === 'discovery') {
      this.discoverWindows();
      this.discoverTunnels();
      this.verifyLocalEndpoints();
      this.discoverLan();
    }
  }
  discoverTunnels() {
    discoverProfiles(this);
    // Check local forwards even if the previous LAN scan is still running.
    const host = '127.0.0.1';
    // An open viewer already owns this forward. A second X.224 negotiation
    // would travel through the same SSH connection only to abort before TLS.
    const inUse = new Set();
    for (const {computer} of this.app.viewers?.values() || []) {
      if (computer && (computer.host === host || /^localhost\.?$/i.test(computer.host)))
        inUse.add(computer.port);
    }
    for (const computer of this.app.computers || []) {
      if (computer.protocol === 'vnc' && (computer.host === host || /^localhost\.?$/i.test(computer.host)))
        inUse.add(computer.port);
    }
    for (let port = 13390; port <= 13399; port++) {
      if (inUse.has(port)) continue;
      this.probeService({
        id:'tunnel:' + port, name:'RDP tunnel ' + port, host, address:host,
        protocol:'rdp', discovered:true,
        discovery:{seenAt:Date.now(), source:'Local tunnel'},
      }, port);
    }
  }
  openDiscoverySockets(id, host, port, interfaces = localInterfaces(this), options = {}) {
    this.close(id);
    // A UDP socket that is merely sent to multicast follows the default route.
    // Bind one ephemeral socket to each active IPv4 address so mDNS and
    // WS-Discovery are sent on every attached LAN, not just the primary one.
    const addresses = [...new Set(interfaces.map(item => item.address))];
    for (const local of addresses.length ? addresses : [null]) {
      let socket;
      try {
        socket = this.socket(2);
        if (local) {
          const address = this.address(local, 1, 2);
          new DataView(address).setUint16(2, 0); // an ephemeral source port
          if (this.api.bind(socket, address, 16)) throw Error('Cannot bind discovery socket');
        }
        const channelId = id + ':' + (local || 'default');
        this.channels.set(channelId, {socket, udp:true, address:this.address(host, port, 2), queue:[],
          discovery:id, ...options});
      } catch (error) {
        if (socket !== undefined) this.closeSocket(socket);
        // One unavailable interface must not suppress discovery on the rest.
        if (!addresses.length) throw error;
      }
    }
  }
  discoverWindows() {
    for (const [id, channel] of this.channels) if (channel.probeComputer && !channel.lanProbe) this.close(id);
    const probeId = 'urn:uuid:' + 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => Math.floor(Math.random()*16).toString(16));
    this.openDiscoverySockets('ws-discovery', '239.255.255.250', 3702, localInterfaces(this),
      {probeId, deadline:Date.now() + 5000, seen:new Set()});
    this.writeBytes('ws-discovery', wsProbe(probeId));
  }
  discoverLan() {
    if (this.scanQueue?.length || [...this.channels.values()].some(channel=>channel.lanProbe)) return;
    const interfaces = localInterfaces(this);
    const own = new Set(interfaces.map(item => item.address));
    const addresses = new Set(interfaces.flatMap(item => scanAddresses(item.address, item.mask)));
    this.scanQueue = [...addresses].filter(host => !own.has(host)).slice(0, 4096)
      .flatMap(host => [3389,5900].map(port => ({host,port})));
    this.fillScan();
  }
  verifyLocalEndpoints() {
    // A quiet or sleeping Mac may answer through the OS name service without
    // replying to our multicast socket. Verify route hints before deduping.
    for (const computer of this.app.computers || []) {
      if (computer.sshHost) continue;
      const name = computer.host.toLowerCase().replace(/\.$/, '');
      if (!name.endsWith('.local')) continue;
      const id = 'discovery-forward:' + name;
      if (this.channels.has(id)) continue;
      try {
        this.resolve(id, name, computer.port, null, address => {
          const ip = [...new Uint8Array(address, 4, 4)].join('.');
          // Cover the next 30-second scan while its asynchronous lookup runs.
          this.app.recordDiscoveryAddress(name, ip, 40);
          this.app.send({resolvedLocalHost:{name, address:ip}});
        });
      } catch (_) { /* An offline name supplies no evidence for this scan. */ }
    }
  }
  fillScan() {
    if (!this.scanQueue?.length) return;
    let active=[...this.channels.values()].filter(channel=>channel.lanProbe).length;
    while (this.scanQueue?.length && active<24) {
      const {host,port}=this.scanQueue.shift();
      this.probeService({id:'lan:'+host+':'+port,name:host,hostname:host,host,address:host,
        discovered:true,discovery:{seenAt:Date.now(),complete:true,sharing:[],source:'LAN probe'}},port,true);
      active=[...this.channels.values()].filter(channel=>channel.lanProbe).length;
    }
  }
  // Read only the RFB version from the endpoint in the open dialog.
  // No client handshake or credentials are sent. A silent server leaves
  // the user's current selection alone.
  readSharingGreeting({host,port,request,cancel}) {
    const id = 'service-probe:dialog';
    this.close(id);
    if (cancel || !Number.isSafeInteger(request)) return;
    try {
      this.resolve(id,host,port,null,address => {
        this.openAddress(id,host,port,null,address);
        Object.assign(this.channels.get(id), {
          sharingRequest:request, probeProtocol:'vnc', probeBytes:new Uint8Array(),
          deadline:Date.now()+3000
        });
      });
    } catch { this.close(id); }
  }
  probeService(computer,port,lanProbe=false) {
    const address = computer.sshHost ? '127.0.0.1' : computer.address;
    const id='service-probe:'+address+':'+port;
    if (this.channels.has(id)) return;
    try {
      this.open(id,address,port);
      const channel=this.channels.get(id);
      channel.probeComputer=computer; channel.probePort=computer.sshHost ? computer.port : port; channel.lanProbe=lanProbe;
      channel.deadline=Date.now()+(computer.sshHost ? 10000 : lanProbe?1000:2000);
      channel.probeBytes=new Uint8Array();
      channel.probeProtocol = port === 3389 || computer.protocol === 'rdp' ? 'rdp' : 'vnc';
      if (channel.probeProtocol === 'rdp') this.writeBytes(id, rdpProbe);
    } catch (_) { /* Closed ports do not create tiles or connection errors. */ }
  }
  probeRdp(computer) {
    this.probeService(computer,3389);
  }
  nameDiscovered(computer) {
    // Reverse DNS identifies this computer, not the desktop behind a forward.
    if (computer.address === '127.0.0.1' && computer.discovery?.source === 'Local tunnel') {
      this.app.send({discoveredComputer:computer});
      return;
    }
    if (this.app.tailscale?.discovered(computer)) return;
    this.app.send({discoveredComputer:computer});
    this.lookupDiscoveryName(computer);
    if (this.windows) return;
    const id='discovery-name:'+computer.address+':'+computer.port;
    if (this.channels.has(id)) return;
    if ([...this.channels.values()].filter(channel => channel.reverseLookup).length >= 16) return;
    this.lookupLoop ??= new PollLoop(new ResolverAdapter());
    const lookup = this.lookupLoop.startReverseLookup(computer.address);
    const channel = {socketClosed:true, reverseLookup:true, lookup, deadline:Date.now() + 10000};
    this.channels.set(id, channel);
    lookup.promise.then(value => {
      if (this.channels.get(id) !== channel) return;
      this.channels.delete(id);
      const name = value.trim().replace(/\.$/, '');
      if (!name || name.length > 253 || /[\s\0]/.test(name) || name === computer.address) return;
      this.app.send({discoveredComputer:{...computer,name:name.replace(/\.local$/i,''),
        hostname:name,host:name}});
    }, () => { if (this.channels.get(id) === channel) this.channels.delete(id); });
  }
  lookupDiscoveryName(computer) {
    if (!computer.address || computer.name !== computer.address) return;
    this.discoveryNames ??= new Map();
    let entry = this.discoveryNames.get(computer.address);
    if (entry && Date.now() - entry.time < 60000) {
      entry.computers.set(computer.id, computer);
      if (entry.name) this.publishDiscoveryName(entry, entry.name, entry.nameSource);
      return;
    }
    if (this.discoveryNames.size >= 512) this.discoveryNames.delete(this.discoveryNames.keys().next().value);
    entry = {time:Date.now(), computers:new Map([[computer.id, computer]])};
    this.discoveryNames.set(computer.address, entry);
    // Bound open UDP lookups independently of TCP service probes.
    if ([...this.channels.values()].filter(channel => channel.nameLookup).length >= 32) return;
    for (const netbios of [false, true]) {
      const id = 'discovery-name-udp:' + computer.address + ':' + netbios;
      try {
        const socket = this.socket(2);
        const transaction = netbios ? 1 + Math.floor(Math.random() * 65534) : 0;
        this.channels.set(id, {socket, udp:true, queue:[],
          address:this.address(netbios ? computer.address : '224.0.0.251', netbios ? 137 : 5353, 2),
          nameLookup:{address:computer.address, entry, netbios, transaction}, deadline:Date.now() + 3000});
        this.writeBytes(id, nameQuery(computer.address, transaction, netbios));
      } catch (_) { this.close(id); }
    }
    this.watchSockets();
  }
  publishDiscoveryName(entry, name, source) {
    const rank = {netbios:1, mdns:2};
    if ((rank[entry.nameSource] || 0) > (rank[source] || 0)) return;
    entry.name = name;
    entry.nameSource = source;
    for (const computer of entry.computers.values()) {
      this.app.send({discoveredComputer:{...computer, name:name.replace(/\.local$/i, ''),
        hostname:name, discovery:{...computer.discovery, displayName:name.replace(/\.local$/i, ''), nameSource:source}}});
    }
  }
  write(id, encoded, inputType) {
    const channel = this.channels.get(id);
    if (!channel || channel.socketClosed) throw Error('Connection is closed');
    if (typeof encoded !== 'string' || encoded.length > 24000 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) throw Error('Invalid network data');
    if (inputType !== undefined && inputType !== 'key' && inputType !== 'pointer') throw Error('Invalid input message type');
    let bytes;
    try { bytes = decodeBase64Quartets(encoded); }
    catch (error) { throw Error('Invalid network data', {cause:error}); }
    this.writeBytes(id, bytes, inputType);
  }
  writeBytes(id, bytes, inputType) {
    const channels = this.channels.has(id) ? [this.channels.get(id)]
      : [...this.channels.values()].filter(channel => channel.discovery === id && !channel.socketClosed);
    if (!channels.length || channels.some(channel => channel.socketClosed)) throw Error('Connection is closed');
    if (!bytes.length) return;
    for (const channel of channels) {
      if (channel.queue.reduce((size, item) => size + item.data.length - (item.offset || 0), 0) + bytes.length > 1048576)
        throw Error('Outgoing network queue is full');
    }
    for (const channel of channels) channel.queue.push({data: bytes, inputType});
    // Flush in the WebView message callback; a blocked socket retains its queue
    // for the regular poll, preserving protocol order and bounded GUI work.
    for (const channel of channels) if (!channel.connecting && !channel.udp) this.flush(channel, Date.now() + 2);
    this.watchSockets();
  }

  written(channel, item) {
    if (item.inputType === 'key') channel.writtenKeys = (channel.writtenKeys || 0) + 1;
    if (item.inputType === 'pointer') channel.writtenPointers = (channel.writtenPointers || 0) + 1;
  }
  inputSummary(id) {
    const channel = this.channels.get(id);
    if (!channel || channel.udp) return {};
    // Count completed nonblocking writes, without retaining input contents.
    return {writtenKeys: channel.writtenKeys || 0, writtenPointers: channel.writtenPointers || 0,
      pendingWriteBytes: channel.queue.reduce((size, item) => size + item.data.length - (item.offset || 0), 0)};
  }

  poll(readySocket) {
    if (this.closed || this.polling) return;
    this.polling = true;
    try { this.drain(readySocket); }
    catch (error) {
      console.error('Relay network polling failed: ' + error.message);
      throw error;
    }
    finally {
      this.polling = false; this.watchSockets();
    }
  }

  stopWorker(pid) {
    this.api.kill(pid, 15);
    this.stoppingWorkers ??= new Map();
    this.stoppingWorkers.set(pid, performance.now() + 1000);
    this.reapWorkers();
  }

  reapWorkers(shutdown = false) {
    if (!this.stoppingWorkers?.size) return;
    const status = new Int32Array(1);
    for (const [pid, deadline] of this.stoppingWorkers) {
      // Only unreaped children are tracked, so their PIDs cannot be recycled.
      // On exit, finish cleanup before an in-place reload replaces this process.
      if (shutdown || performance.now() >= deadline) this.api.kill(pid, 9);
      let result;
      do { result = this.api.waitpid(pid, status.buffer, shutdown ? 0 : 1); }
      while (result < 0 && this.error() === 4);
      if (result !== 0) this.stoppingWorkers.delete(pid);
    }
  }

  drain(readySocket) {
    this.reapWorkers();
    for (const [id,client] of this.javascriptRdp || []) {
      client.poll();
      if (client.closed) this.javascriptRdp.delete(id);
    }
    this.lookupLoop?.pollLookups();
    this.fillScan();
    // Yield to the GUI after a small batch; rotate connections for fairness.
    const deadline = Date.now() + 8;
    this.bridge?.poll(deadline, readySocket);
    const channels = [...this.channels];
    const start = (this.pollIndex || 0) % Math.max(1, channels.length);
    for (let index = 0; index < channels.length; index++) {
      if (index && Date.now() >= deadline) break;
      const position = (start + index) % channels.length;
      const [id, channel] = channels[position];
      if (readySocket !== undefined && channel.socket !== readySocket && channel.rdp?.control !== readySocket) continue;
      this.pollIndex = position + 1;
      try {
        const socket = channel.socket;
        if ((channel.sharingRequest || channel.probeId || channel.probeComputer || channel.nameLookup || channel.reverseLookup) && Date.now() > channel.deadline) {
          this.close(id); continue;
        }
        if (channel.reverseLookup) continue;
        if (channel.lookup) {
          if (channel.lookupError) throw channel.lookupError;
          if (channel.address) {
            this.channels.delete(id);
            channel.done(channel.address);
          } else if (Date.now() > channel.deadline) throw Error('Hostname lookup timed out for ' + channel.host);
          continue;
        }
        if (channel.ssh && !channel.ssh.ready) { channel.ssh.poll(channel); continue; }
        channel.rdp?.poll();
        if (channel.rdp?.certificate) {
          const fingerprint = channel.rdp.certificate;
          this.close(id);
          channel.certificateDone({fingerprint});
          continue;
        }
        if (channel.terminalDeadline) {
          if (Date.now() >= channel.terminalDeadline) {
            this.close(id);
            channel.stream.error('RSA-AES login did not complete. Check the server’s configured Username and password.');
          }
          continue;
        }
        if (channel.connecting) {
          if (Date.now() > channel.deadline) throw Error(`No TCP response from ${channel.host}:${channel.port}`);
          if (!this.ready(socket)) continue;
          const error = new Int32Array(1), length = new Uint32Array([4]);
          if (this.api.getsockopt(socket, this.windows || this.mac ? 65535 : 1, this.windows || this.mac ? 0x1007 : 4, error.buffer, length.buffer) || error[0]) throw Error('Connection refused');
          channel.connecting = false;
          channel.stream?.connected();
          if (!id.startsWith('service-probe:')) this.app.send({network: {id, state: 'connected'}});
        }
        this.flush(channel, deadline);
        for (let count = 0; count < 16 && Date.now() < deadline; count++) {
          if (channel.stream && !channel.stream.writable()) break;
          // Reserve space for a WebSocket header before the TCP payload.
          const bytes = new ArrayBuffer(65546);
          const source = new Uint8Array(16), sourceLength = new Uint32Array([16]);
          const received = channel.udp
            ? Number((this.windows ? this.api : this.api.i64).recvfrom(socket,
                Native.pointer(Native.address(bytes) + 10n), this.windows ? 65536 : 65536n,
                0, source.buffer, sourceLength.buffer))
            : this.receive(socket, bytes, 65536, 10);
          if (received < 0) break;
          if (!received) { if (!channel.udp) throw Error('Remote computer disconnected'); break; }
          if (channel.nameLookup) {
            const lookup = channel.nameLookup;
            const sourceAddress = [...source.slice(4,8)].join('.');
            if (sourceAddress !== lookup.address) continue;
            const name = nameReply(new Uint8Array(bytes,10,received), lookup.address, lookup.transaction, lookup.netbios);
            if (name) {
              if (!this.ownAddresses?.has(sourceAddress) && !sourceAddress.startsWith('127.')) this.app.confirmNetworkReachability();
              this.publishDiscoveryName(lookup.entry, name, lookup.netbios ? 'netbios' : 'mdns'); this.close(id); break; }
          } else if (channel.probeId) {
            const address = [...source.slice(4,8)].join('.');
            for (const computer of wsComputers(new Uint8Array(bytes,10,received), address, channel.probeId)) {
              if (!this.ownAddresses?.has(address) && !address.startsWith('127.')) this.app.confirmNetworkReachability();
              if (channel.seen.has(address) || channel.seen.size >= 64) continue;
              channel.seen.add(address);
              this.nameDiscovered(computer);
              this.probeRdp(computer);
            }
          } else if (channel.probeComputer || channel.sharingRequest) {
            const previous = channel.probeBytes;
            const data = new Uint8Array(previous.length + received);
            data.set(previous); data.set(new Uint8Array(bytes,10,received), previous.length);
            if (data.length > 1024) { this.close(id); break; }
            channel.probeBytes = data;
            const protocol = channel.probeProtocol;
            if (data.length >= (protocol === 'rdp' ? 11 : 12)) {
              if (protocol === 'vnc' ? vncReply(data) : rdpReply(data)) {
                if (channel.sharingRequest) {
                  this.app.send({sharingGreeting:{request:channel.sharingRequest,backend:vncBackend(data)}});
                  this.close(id);
                  break;
                }
                const {address, tailscalePeer} = channel.probeComputer;
                const owners = tailscalePeer ? Object.keys(this.app.tailscale.links)
                  .filter(id => this.app.tailscale.links[id].peer === tailscalePeer) : [];
                const backend = protocol === 'vnc' ? vncBackend(data) : 'rdp';
                if (channel.probeComputer.sshHost) {
                  this.app.send({serviceReply:{protocol,port:channel.probePort,owners:[channel.probeComputer.id]},
                    discoveredComputer:{...channel.probeComputer,backend,
                    discovery:{...channel.probeComputer.discovery,complete:true,sharing:[protocol]}}});
                  this.close(id);
                  break;
                }
                this.app.send({serviceReply:{address, protocol, backend, port:channel.probePort, owners}});
                this.nameDiscovered({...channel.probeComputer,
                  port:channel.probePort, protocol,
                  backend,
                  ...(channel.probePort === 5902 && backend === 'apple'
                    ? {audio:false, encodings:{apple:'H.264'}} : {}),
                  discovery:{...channel.probeComputer.discovery,
                    complete:true, sharing:[protocol]}});
              }
              this.close(id); break;
            }
          } else if (channel.stream) channel.stream.receive(bytes, received);
          else {
            const address = [...source.slice(4,8)].join('.');
            const peer = channel.udp && !address.startsWith('127.') && address !== '0.0.0.0' && !this.ownAddresses?.has(address);
            this.app.send({network: {id:channel.discovery || id, peer, data: base64(new Uint8Array(bytes, 10, received))}});
          }
        }
      } catch (error) {
        if (channel.rsaAuthenticating && channel.stream && !channel.socketClosed) {
          // Give the browser time to decrypt the final authentication result
          // before EOF tears down its viewer. This applies only to RSA-AES.
          this.closeSocket(channel.socket); channel.socketClosed = true;
          channel.terminalDeadline = Date.now() + 500;
          continue;
        }
        if (id === 'service-probe:dialog' || id.startsWith('discovery-forward:')) { this.close(id); continue; }
        if (error.retryable !== false) this.app.tailscale?.failed(id,channel.host,channel.port);
        this.close(id);
        if (channel.probeId || channel.probeComputer || channel.reverseLookup || channel.nameLookup) continue;
        const detail = channel.ssh ? error.message : channel.host + ':' + channel.port + ': ' + error.message;
        if (channel.stream) channel.stream.error(detail, error.retryable);
        else this.app.send({network: {id, state: 'error', detail: error.message}});
      }
    }
  }
  close(id) {
    const grouped = [...this.channels].filter(([channelId, channel]) => channelId !== id && channel.discovery === id).map(([channelId]) => channelId);
    for (const channelId of grouped) this.close(channelId);
    this.javascriptRdp?.get(id)?.close();
    this.javascriptRdp?.delete(id);
    const channel = this.channels.get(id);
    channel?.ssh?.close();
    channel?.rdp?.close();
    channel?.lookup?.cancel();
    if (channel && !channel.socketClosed) this.closeSocket(channel.socket);
    this.channels.delete(id);
  }
  shutdown() {
    if (this.closed) return;
    this.closed = true;
    // Stop notifications before dropping clients; cleanup can invoke callbacks.
    this.events.close();
    this.scanQueue=[];
    this.bridge?.shutdown();
    for (const client of this.javascriptRdp?.values() || []) client.close();
    this.javascriptRdp?.clear();
    for (const id of [...this.channels.keys()]) this.close(id);
    this.reapWorkers(true);
    this.lookupLoop?.close();
  }
}
