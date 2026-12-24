// MS-RDPBCGR 2.2.1.1/2: TPKT, X.224 and enhanced-security negotiation.
// Pure JavaScript: usable in the viewer and in the standalone transport probe.
export const securityProtocols = {tls:1, credssp:2, rdstls:4, credsspExtended:8};

export function connectionRequest(protocols = 3, routingToken = new Uint8Array()) {
  if (!Number.isInteger(protocols) || protocols < 1 || (protocols & ~15))
    throw Error('Unsupported RDP security protocols');
  if (!(routingToken instanceof Uint8Array) || routingToken.length > 241 ||
      (routingToken.length && (routingToken.at(-2) !== 13 || routingToken.at(-1) !== 10)))
    throw Error('Invalid RDP redirection routing token');
  const bytes = new Uint8Array(19 + routingToken.length);
  bytes.set([3,0,0,0,bytes.length - 5,0xe0,0,0,0,0,0]);
  bytes.set(routingToken, 11);
  bytes.set([1,0,8,0], 11 + routingToken.length);
  const view = new DataView(bytes.buffer);
  view.setUint16(2, bytes.length);
  view.setUint32(15 + routingToken.length, protocols, true);
  return bytes;
}

const failures = {
  1:'Server requires TLS', 2:'Server disallows TLS', 3:'Server has no TLS certificate',
  4:'Server rejected the requested security protocols', 5:'Server requires NLA/CredSSP',
  6:'Server requires TLS with client authentication',
};

export function connectionConfirm(bytes, requested = 3) {
  if (!(bytes instanceof Uint8Array) || bytes.length !== 19)
    throw Error('Expected an enhanced-security X.224 connection confirm');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes[0] !== 3 || bytes[1] !== 0 || view.getUint16(2) !== bytes.length ||
      bytes[4] !== bytes.length - 5 || bytes[5] !== 0xd0 || bytes[10] !== 0 || view.getUint16(13, true) !== 8)
    throw Error('Invalid RDP connection confirm');
  const value = view.getUint32(15, true);
  if (bytes[11] === 3) throw Object.assign(Error(failures[value] || 'Unknown RDP negotiation failure ' + value), {rdpFailure:value});
  if (bytes[11] !== 2 || !Object.values(securityProtocols).includes(value) || !(requested & value))
    throw Error('Server selected an unrequested RDP security protocol');
  return {protocol:value, flags:bytes[12], name:Object.keys(securityProtocols).find(name => securityProtocols[name] === value)};
}

// Streaming framing handles split headers and coalesced packets without allowing
// a peer to grow the pending buffer beyond one maximum-sized TPKT packet.
export class TpktReader {
  constructor() { this.pending = new Uint8Array(); }
  feed(input, receive) {
    if (!(input instanceof Uint8Array)) throw Error('Expected RDP bytes');
    let offset = 0;
    while (offset < input.length) {
      let needed = 4;
      if (this.pending.length >= 4) {
        needed = this.pending[2] * 256 + this.pending[3];
        if (needed < 7) throw Error('Invalid TPKT length');
      }
      const count = Math.min(needed - this.pending.length, input.length - offset);
      const combined = new Uint8Array(this.pending.length + count);
      combined.set(this.pending); combined.set(input.subarray(offset, offset + count), this.pending.length);
      this.pending = combined; offset += count;
      if (combined.length < 4) continue;
      if (combined[0] !== 3 || combined[1] !== 0) throw Error('Invalid TPKT header');
      const length = combined[2] * 256 + combined[3];
      if (length < 7) throw Error('Invalid TPKT length');
      if (combined.length === length) {
        this.pending = new Uint8Array();
        receive(combined);
      }
    }
  }
}
