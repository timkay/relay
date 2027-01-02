// Only the local Tailscale daemon supplies peer identity and endpoint evidence.
// Human-facing names are display labels, never evidence that two hosts match.
export function ipv4(value) {
  return typeof value === 'string' && /^(?:\d{1,3}\.){3}\d{1,3}$/.test(value) && value.split('.').every(part=>Number(part)<=255);
}
export function privateAddress(address) {
  const parts=address.split('.').map(Number);
  return ipv4(address) && (parts[0]===10 || parts[0]===192 && parts[1]===168 || parts[0]===172 && parts[1]>=16 && parts[1]<=31);
}
export function peers(status) {
  return Object.values(status?.Peer || {}).slice(0,512).flatMap(peer=>{
    const addresses=(peer.TailscaleIPs || []).filter(ipv4);
    if (!addresses.length || typeof peer.ID!=='string' || !peer.ID || peer.ID.length>128) return [];
    const endpoint=/^(\d+\.\d+\.\d+\.\d+):\d+$/.exec(peer.CurAddr || '');
    return [{id:peer.ID,name:String(peer.HostName || peer.DNSName || addresses[0]).slice(0,100),
      hostname:String(peer.DNSName || '').replace(/\.$/,''),addresses,
      lan:endpoint && privateAddress(endpoint[1]) ? endpoint[1] : '',online:peer.Online!==false}];
  });
}
export function correlate(computers, inventory=null, previous={}) {
  const links={};
  for (const computer of computers) {
    if (computer.sshHost) continue;
    const saved=previous[computer.id];
    const bound=saved?.host===computer.host && saved.port===computer.port && saved.backend===computer.backend;
    if (bound && (saved.deviceId || ['address','dns','hostname'].includes(saved.source))) {
      // A scan supplies routes; it does not decide whether this computer exists.
      // null means no successful inventory yet. A missing peer is not an IP
      // reassignment, and neither condition invalidates cached routes.
      const {unavailable, ...link} = saved;
      if (saved.deviceId) { links[computer.id] = link; continue; }
      const peer = inventory?.find(item => item.id === saved.peer);
      if (peer && saved.source !== 'hostname') {
        link.addresses = [...peer.addresses, ...(peer.lan ? [peer.lan] : [])];
      }
      const candidates = [computer.host, ...(link.addresses || [])];
      const conflicts = new Set(saved.blockedAddresses || []);
      for (const address of candidates) {
        const owners = inventory?.filter(item => item.addresses.includes(address) || item.lan === address) || [];
        if (owners.some(item => item.id !== saved.peer)) conflicts.add(address);
        else if (owners.some(item => item.id === saved.peer)) conflicts.delete(address);
      }
      // A peer's replacement Tailscale IP is authoritative. Keep its old IP
      // out of retries even before that IP is seen assigned to somebody else.
      if (peer && tunnelAddress(computer.host) && !peer.addresses.includes(computer.host))
        conflicts.add(computer.host);
      link.blockedAddresses = [...conflicts];
      if (saved.source !== 'hostname') { links[computer.id] = link; continue; }
      // Display-name hints must be checked for ambiguity on each successful scan.
      if (inventory === null) { links[computer.id] = link; continue; }
    }
    const host=computer.host.toLowerCase().replace(/\.$/,'');
    // lastAddress describes a previous connection, not the current owner of an
    // address. Using it here could bind a saved computer to a different phone.
    let matches=(inventory || []).filter(peer=>peer.addresses.includes(host) || host===peer.lan ||
      peer.hostname.toLowerCase()===host);
    let source=ipv4(host) ? 'address' : 'dns';
    if (!matches.length && /^[a-z0-9_-]+\.local$/.test(host)) {
      const label=host.slice(0,-6);
      // A unique hostname is a routing hint, never permission to merge tiles or
      // transfer trust. A second peer with that name makes this ambiguous.
      matches=(inventory || []).filter(peer=>peer.name.toLowerCase()===label ||
        peer.hostname.toLowerCase().split('.')[0]===label);
      source='hostname';
    }
    if (matches.length===1) links[computer.id]={host:computer.host,port:computer.port,backend:computer.backend,
      peer:matches[0].id,addresses:[...matches[0].addresses,...(matches[0].lan?[matches[0].lan]:[])],source};
  }
  return links;
}
export function deviceInfo(value) {
  if (!value || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value.id || '') ||
      !Array.isArray(value.addresses) || value.addresses.length>16) throw Error('Invalid remote device identity');
  const addresses=value.addresses.filter(item=>ipv4(item?.address) &&
    !['0','127'].includes(item.address.split('.')[0]) && Number(item.address.split('.')[0])<224)
    .map(item=>({address:item.address,vpn:item.vpn===true}));
  const preferred=item=>{
    const [first,second]=item.address.split('.').map(Number);
    return item.vpn && first===100 && second>=64 && second<=127;
  };
  addresses.sort((a,b)=>Number(preferred(b))-Number(preferred(a)));
  return {id:value.id.toLowerCase(),addresses:[...new Set(addresses.map(item=>item.address))]};
}
function tunnelAddress(address) {
  const [first, second] = String(address).split('.').map(Number);
  return ipv4(address) && first === 100 && second >= 64 && second <= 127;
}

// Shared by desktop and mobile. Ordering is a preference, not a requirement
// that a particular discovery source be available before attempting a socket.
export function candidateRoutes(host, addresses = [], blocked = []) {
  const known = addresses.filter(ipv4);
  return [...new Set([...known.filter(tunnelAddress), host, ...known])]
    .filter(address => address && !blocked.includes(address));
}

export function liveLanAddresses(computer, discovery, now = Date.now()) {
  const name = computer.host.toLowerCase().replace(/\.$/, '');
  if (!name.endsWith('.local')) return [];
  const replies = discovery?.get(name);
  if (!replies) return [];
  return [...replies].reverse().filter(([ip, expiry]) => expiry > now && privateAddress(ip)).map(([ip]) => ip);
}

export function routes(computer, links, live = []) {
  const saved = links[computer.id];
  const bound = saved?.host === computer.host && saved.port === computer.port && saved.backend === computer.backend;
  const choices = candidateRoutes(computer.host, bound ? saved.addresses || [] : [],
    bound ? saved.blockedAddresses || [] : []);
  const current = live.filter(ip => !bound || !saved.blockedAddresses?.includes(ip));
  // A fresh answer supersedes the saved route even for a parked viewer.
  if (current.length) return [...new Set([...current, ...choices])];
  const last = computer.lastAddress;
  if (computer.identity?.macAddress && last?.host === computer.host && ipv4(last.address) &&
      privateAddress(last.address) && !ipv4(computer.host) && !(bound && saved.blockedAddresses?.includes(last.address))) {
    // Sleeping computers may stop answering mDNS. Keep the saved name for
    // rediscovery and authentication, but try its known LAN endpoint first.
    const beforeName = choices.indexOf(computer.host);
    if (beforeName >= 0) choices.splice(beforeName, 0, last.address);
  }
  return [...new Set(choices)];
}

// Track failures per connection, independently of discovery and saved identity.
// Every currently known candidate gets a turn before another retry cycle starts.
export class RouteAttempts {
  constructor() { this.failures = new Map(); }
  select(id, choices) {
    const failed = this.failures.get(id) || new Set();
    const available = choices.filter(address => !failed.has(address));
    if (available.length) return available[0];
    this.reset(id);
    return choices[0];
  }
  failed(id, address) {
    if (!address) return;
    const failed = this.failures.get(id) || new Set();
    failed.add(address);
    this.failures.set(id, failed);
  }
  reset(id) { this.failures.delete(id); }
}

// Only a live protocol probe can supply an alternate port. Do not guess across
// protocols or replace a working configured endpoint, even if another is found.
export function servicePort(computer, address, failed, services, now=Date.now()) {
  if (computer.manualAddress || !computer.discovered || computer.backend==='apple' ||
      !failed.has(address+':'+computer.port)) return computer.port;
  const live=services.filter(service=>service.address===address && service.protocol===computer.protocol &&
    (service.backend||service.protocol)===(computer.backend||computer.protocol) && now-service.time<60000);
  if (live.some(service=>service.port===computer.port)) return computer.port;
  const ports=[...new Set(live.map(service=>service.port))];
  return ports.length===1 ? ports[0] : computer.port;
}
