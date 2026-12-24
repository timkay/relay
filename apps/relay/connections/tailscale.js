import {AgentProcess} from '../../../js/nicotine/code-agent/process.js';
import {utf8} from '../../../js/nicotine/text.js';
import {peers,correlate,routes,liveLanAddresses,deviceInfo,servicePort,RouteAttempts} from '../remote/tailscale.js';

// The installed CLI owns authentication. Its bounded child never blocks the UI.
export class TailscaleInventory {
  constructor(app) {
    this.app=app; this.inventory=null; this.attempts=new RouteAttempts();
    this.state='unknown';
    this.path=app.directory+'/tailscale-peers.json';
    try { this.links=JSON.parse(app.readText(this.path)||'{}'); }
    catch (_) { this.links={}; }
    if (!this.links || typeof this.links!=='object' || Array.isArray(this.links)) this.links={};
    this.links=correlate(app.computers,null,this.links);
    this.failedEndpoints=new Set(); this.services=new Map();
    this.programs=nicotine.platform==='windows'
      ? [(app.environment('ProgramFiles')||'C:/Program Files')+'/Tailscale/tailscale.exe']
      : ['tailscale',...(nicotine.platform==='macos' ? ['/opt/homebrew/bin/tailscale','/usr/local/bin/tailscale','/Applications/Tailscale.app/Contents/MacOS/Tailscale'] : [])];
  }
  addresses(computer) {
    const mac = computer.identity?.macAddress;
    const live = liveLanAddresses(computer, this.app.discoveryAddresses);
    return routes(computer, this.links, live).filter(address => {
      if (live.includes(address)) return true;
      if (!mac || address !== computer.lastAddress?.address || address === computer.host) return true;
      const neighbor = this.app.network?.neighborMac?.(address);
      return !neighbor || neighbor.toLowerCase() === mac.toLowerCase();
    });
  }
  select(computer) {
    return this.attempts.select(computer.id, this.addresses(computer));
  }
  endpoint(computer) {
    this.refresh();
    const host = this.select(computer);
    if (!host) throw Error('Known addresses now identify a different computer. Scan for its current address.');
    const port = servicePort(computer, host, this.failedEndpoints, [...this.services.values()]);
    return {host, port};
  }
  failed(id, address, port) {
    const computer = this.app.computers.find(item => item.id === id);
    if (!computer) return;
    this.failedEndpoints.add(address + ':' + (port || computer.port));
    this.attempts.failed(id, address);
    this.refresh();
  }
  reset(id) { this.attempts.reset(id); }
  discovered(computer) {
    if (!computer.tailscalePeer) return false;
    this.services.set(computer.address+':'+computer.port,{address:computer.address,
      port:computer.port,protocol:computer.protocol,backend:computer.backend,time:Date.now()});
    // A probe is route information for a saved connection. It must not make a
    // second tile or merge independently configured computers by their names.
    return this.app.computers.some(saved=>this.links[saved.id]?.peer===computer.tailscalePeer &&
      saved.protocol===computer.protocol && (saved.backend||saved.protocol)===(computer.backend||computer.protocol));
  }
  discoveryOwner(candidate) {
    const records = [...this.app.computers, candidate];
    const links = correlate(records, this.inventory, this.links);
    const replacements = globalThis.RelayComputerIdentity.discoveryDuplicates(records,
      id => id !== candidate.id, links, this.app.discoveryAddresses);
    return replacements.find(item => item.previous === candidate.id)?.working || '';
  }
  authenticated(computer,value) {
    if (computer.backend!=='apple') return;
    const info=deviceInfo(value), saved=this.links[computer.id];
    if (saved?.host===computer.host && saved.deviceId && saved.deviceId!==info.id)
      throw Error('The remote device identity changed. Review this connection before using its other addresses.');
    this.links[computer.id]={host:computer.host,port:computer.port,backend:computer.backend,
      deviceId:info.id,addresses:info.addresses};
    computer.identity={...computer.identity,deviceId:info.id};
    const aliases=[];
    for (const other of this.app.computers) {
      if (other.id===computer.id || other.backend!=='apple' || other.port!==computer.port ||
          other.identity?.deviceId && other.identity.deviceId!==info.id) continue;
      const address=other.lastAddress?.host===other.host ? other.lastAddress.address : other.host;
      if (!info.addresses.includes(other.host) && !info.addresses.includes(address)) continue;
      other.identity={...other.identity,deviceId:info.id}; aliases.push(other.id);
      this.links[other.id]={...this.links[computer.id],host:other.host};
    }
    this.app.writeText(this.path,JSON.stringify(this.links)+'\n');
    this.app.writeText(this.app.directory+'/computers.json',JSON.stringify(this.app.computers)+'\n');
    this.app.notify({remoteDeviceIdentity:{id:computer.id,deviceId:info.id,aliases}});
    // New preferred addresses apply on the next connection. Discovery must
    // not tear down a working authenticated stream merely to change its route.
  }
  update() {
    this.links=correlate(this.app.computers,this.inventory,this.links);
    for (const [key,service] of this.services) if (Date.now()-service.time>=60000) this.services.delete(key);
    this.app.writeText(this.path,JSON.stringify(this.links)+'\n');
  }
  refresh() {
    if (this.child || Date.now() < (this.refreshAt || 0)) return;
    this.refreshAt = Date.now() + 30000;
    this.state = 'loading';
    this.start(0);
  }
  report(state, reason) {
    this.state = state;
    this.app.logProtocol?.({id:'tailscale'}, {event:'discovery-inventory-' + state, reason});
  }
  start(index) {
    if (!this.programs[index]) {
      this.report('failed', this.lastError || 'Tailscale CLI is not installed');
      return;
    }
    const chunks = [];
    let size = 0;
    this.programIndex = index;
    try {
      this.deadline = Date.now() + 5000;
      this.child = new AgentProcess(this.programs[index], (bytes, stderr) => {
        if (stderr) return;
        size += bytes.length;
        if (size > 4194304) {
          return;
        }
        chunks.push(bytes);
      }, () => {
        this.child = null;
        let status;
        try {
          if (size > 4194304) throw Error('Tailscale inventory exceeds 4 MiB');
          const bytes = new Uint8Array(size);
          let at = 0;
          for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.length; }
          status = JSON.parse(utf8(bytes));
          if (status.BackendState !== 'Running' || !status.Peer || typeof status.Peer !== 'object' || Array.isArray(status.Peer))
            throw Error('Tailscale did not return a running peer inventory');
        } catch (error) {
          this.lastError = error.message;
          this.start(index + 1);
          return;
        }
        // Do not turn an application/discovery exception into a failed CLI
        // lookup. Only a successfully parsed status can replace the inventory.
        this.inventory = peers(status);
        this.update();
        this.report('ready', this.inventory.length + ' peers');
        this.discover();
      }, ['status', '--json']);
    } catch (error) {
      this.lastError = error.message;
      this.start(index + 1);
    }
  }
  discover() {
    // A TCP probe alone can displace a Relay Remote viewer. Protect the socket
    // before the first frame, and every route the phone reported after login.
    // Authenticated device links have addresses but no Tailscale peer ID.
    const busyPeers = new Set();
    const busyAddresses = new Set();
    const knownRemotes = new Set();
    for (const computer of this.app.computers) {
      // A disconnected phone may still be serving a viewer on another
      // computer. Its authenticated routes already identify the service.
      if (this.links[computer.id]?.deviceId) {
        for (const route of routes(computer, this.links)) knownRemotes.add(route + ':' + computer.port);
      }
      const channel = this.app.network?.channels?.get(computer.id);
      if (!channel && !this.app.viewers?.get(computer.id)?.size) continue;
      const peer = this.links[computer.id]?.peer;
      if (peer) busyPeers.add(peer);
      if (channel?.host) busyAddresses.add(channel.host);
      for (const route of routes(computer, this.links)) busyAddresses.add(route);
    }
    for (const peer of (this.inventory || []).filter(peer=>peer.online).slice(0,64)) {
      if (busyPeers.has(peer.id) || busyAddresses.has(peer.lan) ||
          peer.addresses.some(address => busyAddresses.has(address))) continue;
      const address=peer.addresses[0];
      const saved=this.app.computers.filter(item=>this.links[item.id]?.peer===peer.id);
      const ports=new Set([5900,5902,3389,...saved.map(item=>item.port)]);
      for (const port of ports) {
        if (peer.addresses.some(ip => knownRemotes.has(ip + ':' + port)) ||
            (peer.lan && knownRemotes.has(peer.lan + ':' + port))) ports.delete(port);
      }
      for (const port of ports) this.app.network?.probeService({id:'tailscale:'+peer.id+':'+port,
        tailscalePeer:peer.id,name:peer.name,hostname:peer.hostname||address,
        host:address,address,discovered:true,discovery:{seenAt:Date.now(),complete:true,sharing:[],source:'Tailscale'}},port);
    }
  }
  poll() {
    if (!this.child) return;
    if (Date.now()>this.deadline) {
      this.child.close(); this.child=null;
      this.lastError = 'Tailscale inventory timed out';
      this.start(this.programIndex + 1);
      return;
    }
    this.child.tick();
  }
  close() { this.child?.close(); this.child=null; }
}
