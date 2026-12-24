// NTLMv2 only. Crypto hashes/HMAC/random are injected so the wire layer stays
// independent of Node, WebKit and the native networking adapter.
import {concatenate, ntlmChallenge} from './credssp.mjs';
export function utf16(value) {
  const bytes = new Uint8Array(value.length * 2), view = new DataView(bytes.buffer);
  for (let i = 0; i < value.length; i++) view.setUint16(i * 2,value.charCodeAt(i),true);
  return bytes;
}
export const ascii = value => Uint8Array.from(value, character => character.charCodeAt(0));
export function uint32(value) {
  const bytes = new Uint8Array(4); new DataView(bytes.buffer).setUint32(0,value,true); return bytes;
}
export function equal(left,right) {
  if (left.length !== right.length) return false;
  let mismatch = 0;
  for (let i = 0; i < left.length; i++) mismatch |= left[i] ^ right[i];
  return mismatch === 0;
}

// MD4 is required by NTLM's password-derived key; it is not used for TLS or
// certificate trust. The legacy primitive is deliberately confined to RDP.
export function md4(input) {
  const bytes = new Uint8Array(Math.ceil((input.length + 9) / 64) * 64);
  bytes.set(input); bytes[input.length] = 128;
  const view = new DataView(bytes.buffer);
  view.setBigUint64(bytes.length - 8,BigInt(input.length) * 8n,true);
  const state = new Uint32Array([0x67452301,0xefcdab89,0x98badcfe,0x10325476]);
  const rotate = (value, count) => (value << count) | (value >>> (32 - count));
  const order = [0,8,4,12,2,10,6,14,1,9,5,13,3,11,7,15];
  for (let at = 0; at < bytes.length; at += 64) {
    const words = Array.from({length:16},(_,i) => view.getUint32(at + i * 4,true));
    let [a,b,c,d] = state;
    for (let round = 0; round < 3; round++) {
      const shifts = [[3,7,11,19],[3,5,9,13],[3,9,11,15]][round];
      for (let i = 0; i < 16; i++) {
        const index = round === 0 ? i : round === 1 ? (i % 4) * 4 + Math.floor(i / 4) : order[i];
        const f = round === 0 ? (b & c) | (~b & d) : round === 1 ? (b & c) | (b & d) | (c & d) : b ^ c ^ d;
        const next = rotate((a + f + words[index] + [0,0x5a827999,0x6ed9eba1][round]) | 0,shifts[i % 4]);
        [a,b,c,d] = [d,next,b,c];
      }
    }
    state[0] += a; state[1] += b; state[2] += c; state[3] += d;
  }
  const result = new Uint8Array(16), resultView = new DataView(result.buffer);
  for (let i = 0; i < 4; i++) resultView.setUint32(i * 4,state[i],true);
  bytes.fill(0); state.fill(0);
  return result;
}
export class RC4 {
  constructor(key) {
    if (!key.length) throw Error('Empty NTLM sealing key');
    this.state = Uint8Array.from({length:256},(_,i) => i); this.i = 0; this.j = 0;
    let j = 0;
    for (let i = 0; i < 256; i++) {
      j = (j + this.state[i] + key[i % key.length]) & 255;
      [this.state[i],this.state[j]] = [this.state[j],this.state[i]];
    }
  }
  apply(bytes) {
    const result = new Uint8Array(bytes.length), s = this.state;
    for (let at = 0; at < bytes.length; at++) {
      this.i = (this.i + 1) & 255; this.j = (this.j + s[this.i]) & 255;
      [s[this.i],s[this.j]] = [s[this.j],s[this.i]];
      result[at] = bytes[at] ^ s[(s[this.i] + s[this.j]) & 255];
    }
    return result;
  }
  close() { this.state.fill(0); }
}
function avPairs(info) {
  const pairs = new Map();
  const view = new DataView(info.buffer,info.byteOffset,info.byteLength);
  for (let at = 0; at + 4 <= info.length;) {
    const id = view.getUint16(at,true), length = view.getUint16(at + 2,true); at += 4;
    if (!id) break;
    if (pairs.has(id) || at + length > info.length) throw Error('Invalid NTLM target information');
    pairs.set(id,info.slice(at,at + length)); at += length;
  }
  return pairs;
}
function encodePairs(pairs) {
  return concatenate(...[...pairs].map(([id,value]) => {
    const header = new Uint8Array(4), view = new DataView(header.buffer);
    view.setUint16(0,id,true); view.setUint16(2,value.length,true);
    return concatenate(header,value);
  }),new Uint8Array(4));
}
export function authenticate({negotiate, challenge, username, password, domain = '', host, channelBinding, crypto}) {
  if (typeof username !== 'string' || !username || typeof password !== 'string' ||
      username.length > 256 || password.length > 4096 || domain.length > 256 || !channelBinding || channelBinding.length !== 16)
    throw Error('Invalid NTLM authentication parameters');
  const parsed = ntlmChallenge(challenge);
  if (!(parsed.flags & 0x20000000) || !(parsed.flags & 0x40000000))
    throw Error('NTLM requires 128-bit keys and key exchange');
  const pairs = avPairs(parsed.targetInfo);
  if (!pairs.has(1) || !pairs.has(2)) throw Error('NTLM server omitted computer/domain identity');
  if (username.includes('\\')) {
    const at = username.indexOf('\\'); domain = username.slice(0,at); username = username.slice(at + 1);
  }
  const timestamp = pairs.get(7);
  if (!timestamp || timestamp.length !== 8) throw Error('NTLM server omitted its timestamp');
  const flags = pairs.get(6);
  if (flags && flags.length !== 4) throw Error('Invalid NTLM AV flags');
  const avFlags = flags ? new DataView(flags.buffer,flags.byteOffset,4).getUint32(0,true) : 0;
  pairs.set(6,uint32(avFlags | 2)); // Authenticate message carries a MIC.
  pairs.set(10,channelBinding);
  pairs.set(9,utf16('TERMSRV/' + host));
  const nonce = crypto.random(8), sessionKey = crypto.random(16);
  const secret = utf16(password), ntHash = md4(secret); secret.fill(0);
  const responseKey = crypto.hmac(ntHash,utf16(username.toUpperCase() + domain)); ntHash.fill(0);
  const blob = concatenate(new Uint8Array([1,1,0,0,0,0,0,0]),timestamp,nonce,new Uint8Array(4),encodePairs(pairs),new Uint8Array(4));
  const proof = crypto.hmac(responseKey,concatenate(parsed.challenge,blob));
  const baseKey = crypto.hmac(responseKey,proof); responseKey.fill(0);
  const keyCipher = new RC4(baseKey), encryptedKey = keyCipher.apply(sessionKey);
  keyCipher.close(); baseKey.fill(0);
  const lm = new Uint8Array(24); // Timestamp present: suppress the LM response.
  const nt = concatenate(proof,blob), domainBytes = utf16(domain), userBytes = utf16(username), workstation = utf16('NICOTINE');
  const header = new Uint8Array(88), view = new DataView(header.buffer);
  header.set([78,84,76,77,83,83,80,0,3,0,0,0]);
  let offset = header.length;
  const payload = [lm,nt,domainBytes,userBytes,workstation,encryptedKey];
  for (let i = 0; i < payload.length; i++) {
    const at = 12 + i * 8, length = payload[i].length;
    view.setUint16(at,length,true); view.setUint16(at + 2,length,true); view.setUint32(at + 4,offset,true);
    offset += length;
  }
  const negotiatedFlags = parsed.flags & new DataView(negotiate.buffer,negotiate.byteOffset).getUint32(12,true);
  view.setUint32(60,negotiatedFlags,true); header.set(negotiate.slice(32,40),64);
  const message = concatenate(header,...payload);
  message.set(crypto.hmac(sessionKey,concatenate(negotiate,challenge,message)),72);
  const session = new NtlmSession(sessionKey,crypto); sessionKey.fill(0);
  return {message,session,username,domain};
}
export class NtlmSession {
  constructor(key,crypto) {
    this.crypto = crypto; this.sendSequence = 0; this.receiveSequence = 0; this.closed = false;
    const derive = (direction,kind) => crypto.hash('md5',concatenate(key,ascii(`session key to ${direction} ${kind} key magic constant\0`)));
    this.clientSign = derive('client-to-server','signing'); this.serverSign = derive('server-to-client','signing');
    const clientSeal = derive('client-to-server','sealing'), serverSeal = derive('server-to-client','sealing');
    this.client = new RC4(clientSeal); this.server = new RC4(serverSeal);
    clientSeal.fill(0); serverSeal.fill(0);
  }
  seal(bytes) {
    if (this.closed || this.sendSequence > 0xffffffff) throw Error('NTLM session closed');
    const sequence = uint32(this.sendSequence++);
    const checksum = this.crypto.hmac(this.clientSign,concatenate(sequence,bytes)).slice(0,8);
    const encrypted = this.client.apply(bytes), signed = this.client.apply(checksum);
    return concatenate(uint32(1),signed,sequence,encrypted);
  }
  unseal(bytes) {
    if (this.closed || bytes.length < 16) throw Error('Invalid NTLM sealed message');
    const sequence = uint32(this.receiveSequence);
    if (!equal(bytes.subarray(0,4),uint32(1)) || !equal(bytes.subarray(12,16),sequence)) throw Error('Invalid NTLM signature sequence');
    const plain = this.server.apply(bytes.subarray(16));
    const checksum = this.server.apply(this.crypto.hmac(this.serverSign,concatenate(sequence,plain)).slice(0,8));
    if (!equal(checksum,bytes.subarray(4,12))) { plain.fill(0); this.close(); throw Error('NTLM message integrity failed'); }
    this.receiveSequence++;
    return plain;
  }
  close() { this.closed = true; this.client.close(); this.server.close(); this.clientSign.fill(0); this.serverSign.fill(0); }
}
