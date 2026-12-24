import { ipv4, privateAddress, liveLanAddresses } from './tailscale.js';

// Best effort: a missing link-layer address or an unavailable UDP route must
// never delay or prevent the normal authenticated connection attempt.
export function wakeForConnection(network, computer, addresses) {
  if (computer.selfTest) return;
  const live = liveLanAddresses(computer, network.app.discoveryAddresses);
  for (const address of addresses) {
    if (!ipv4(address)) continue;
    let socket;
    try {
      const neighbor = network.neighborMac?.(address);
      // Inventory can include carrier tunnels and virtual adapters. Use a LAN
      // address or a destination known by the OS to be a direct neighbor.
      if (!privateAddress(address) && !neighbor) continue;
      // A fresh name can resolve to a different interface. Use its local
      // neighbor for this packet only. Authentication still owns saved identity.
      const mac = live.includes(address) && neighbor ? neighbor : computer.identity?.macAddress || neighbor;
      if (!mac || neighbor && neighbor.toLowerCase() !== mac.toLowerCase() ||
          !/^(?:[\da-f]{2}:){5}[\da-f]{2}$/i.test(mac)) continue;
      const target = Uint8Array.from(mac.split(':'), digit => parseInt(digit, 16));
      if ((target[0] & 1) || !target.some(Boolean)) continue;
      const packet = new Uint8Array(102);
      packet.fill(255, 0, 6);
      for (let offset = 6; offset < packet.length; offset += 6) packet.set(target, offset);
      const destination = network.address(address, 9, 2);
      socket = network.socket(2);
      const queue = [{data:packet}];
      network.flush({socket, udp:true, address:destination, queue}, Date.now() + 10);
      network.app.logProtocol?.(computer,{event:queue.length ? 'wake-packet-unsent' : 'wake-packet-sent',reason:address + ':9'});
      return;
    } catch (error) {
      network.app.logProtocol?.(computer,{event:'wake-packet-unsent',reason:address + ': ' + error.message});
    } finally {
      if (socket !== undefined) network.closeSocket(socket);
    }
  }
}
