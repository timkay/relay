// MS-CSSP 2.2.1: bounded DER framing for CredSSP TSRequest messages.
// No credentials or native calls. NTLM proof/key binding is a separate layer.
export function concatenate(...parts) {
  const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) { bytes.set(part, offset); offset += part.length; }
  return bytes;
}
export function der(tag, content) {
  if (!(content instanceof Uint8Array) || content.length > 65535) throw Error('Oversized CredSSP field');
  const length = content.length < 128 ? [content.length] : content.length < 256 ? [0x81,content.length] : [0x82,content.length >>> 8,content.length & 255];
  return concatenate(new Uint8Array([tag,...length]),content);
}
export function tsRequest({token, pubKeyAuth, authInfo, nonce} = {}) {
  const fields = [der(0xa0,der(2,new Uint8Array([6])))];
  if (token) fields.push(der(0xa1,der(0x30,der(0x30,der(0xa0,der(4,token))))));
  if (authInfo) fields.push(der(0xa2,der(4,authInfo)));
  if (pubKeyAuth) fields.push(der(0xa3,der(4,pubKeyAuth)));
  if (nonce) {
    if (nonce.length !== 32) throw Error('CredSSP nonce must be 32 bytes');
    fields.push(der(0xa5,der(4,nonce)));
  }
  return der(0x30,concatenate(...fields));
}
function header(bytes, offset = 0) {
  if (bytes.length - offset < 2) return null;
  const tag = bytes[offset], first = bytes[offset + 1];
  let size = first, start = offset + 2;
  if (first & 128) {
    const count = first & 127;
    if (!count || count > 2) throw Error('Invalid CredSSP DER length');
    if (bytes.length < start + count) return null;
    size = 0;
    for (let index = 0; index < count; index++) size = size * 256 + bytes[start++];
    if (size < 128 || (count === 2 && size < 256)) throw Error('Noncanonical CredSSP DER length');
  }
  return {tag,start,end:start + size};
}
export function fields(bytes) {
  const result = [];
  for (let offset = 0; offset < bytes.length;) {
    const value = header(bytes,offset);
    if (!value || value.end > bytes.length) throw Error('Truncated CredSSP field');
    result.push({tag:value.tag,bytes:bytes.subarray(value.start,value.end)});
    offset = value.end;
  }
  return result;
}
export function only(bytes, tag) {
  const values = fields(bytes);
  if (values.length !== 1 || values[0].tag !== tag) throw Error('Unexpected CredSSP ASN.1 structure');
  return values[0].bytes;
}
function unsigned(bytes) {
  if (!bytes.length || bytes.length > 5 || bytes[0] & 128 ||
      (bytes.length > 1 && bytes[0] === 0 && !(bytes[1] & 128))) throw Error('Invalid CredSSP integer');
  let value = 0;
  for (const byte of bytes) value = value * 256 + byte;
  if (value > 0xffffffff) throw Error('Oversized CredSSP integer');
  return value;
}
function statusCode(bytes) {
  // Some servers send a signed 32-bit status instead of prefixing a high
  // bit with zero. Preserve the status bits without relaxing version parsing.
  if (bytes.length === 4 && (bytes[0] & 128))
    return new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0);
  return unsigned(bytes);
}
export function parseTsRequest(bytes) {
  const result = {}, seen = new Set();
  for (const field of fields(only(bytes,0x30))) {
    if (seen.has(field.tag)) throw Error('Duplicate CredSSP field');
    seen.add(field.tag);
    switch (field.tag) {
      case 0xa0: result.version = unsigned(only(field.bytes,2)); break;
      case 0xa1: result.token = only(only(only(only(field.bytes,0x30),0x30),0xa0),4); break;
      case 0xa2: result.authInfo = only(field.bytes,4); break;
      case 0xa3: result.pubKeyAuth = only(field.bytes,4); break;
      case 0xa4: result.errorCode = statusCode(only(field.bytes,2)); break;
      case 0xa5: result.nonce = only(field.bytes,4); break;
      default: throw Error('Unknown CredSSP field');
    }
  }
  // Versions before 5 lack the nonce-bound server-key proof required here.
  if (!Number.isInteger(result.version) || result.version < 5 || result.version > 6)
    throw Error('Experimental RDP requires CredSSP version 5 or 6');
  if (result.nonce && result.nonce.length !== 32) throw Error('Invalid server nonce');
  if (result.errorCode) {
    // STATUS_LOGON_FAILURE, NO_SUCH_USER, WRONG_PASSWORD, SEC_E_LOGON_DENIED.
    // Account lockout/restriction, protocol and server-proof errors are terminal.
    const authenticationRejected = [0xc000006d, 0xc0000064, 0xc000006a, 0x8009030c].includes(result.errorCode);
    const code = '0x' + result.errorCode.toString(16);
    let message = 'CredSSP rejected the exchange: ' + code;
    if (authenticationRejected)
      message = 'The remote desktop rejected your username or password (' + code + ').';
    else if (result.errorCode === 0x8009030f)
      message = 'Your remote desktop username or password may be incorrect. RDP integrity check failed (' + code + ').';
    throw Object.assign(Error(message), {authenticationRejected});
  }
  return result;
}
export class CredSspReader {
  constructor() { this.pending = new Uint8Array(); }
  feed(bytes, receive) {
    if (this.pending.length + bytes.length > 65539) throw Error('CredSSP input exceeds limit');
    this.pending = concatenate(this.pending,bytes);
    for (;;) {
      const value = header(this.pending);
      if (!value) return;
      if (value.tag !== 0x30) throw Error('Expected CredSSP sequence');
      if (value.end > this.pending.length) return;
      const packet = this.pending.slice(0,value.end);
      this.pending = this.pending.slice(value.end);
      receive(parseTsRequest(packet));
    }
  }
}

// NTLMSSP_NEGOTIATE: Unicode, NTLMv2 extended session security, target info,
// signing/sealing, 128/56-bit keys and key exchange. No account or password.
export function ntlmNegotiate() {
  const bytes = new Uint8Array(40);
  bytes.set([78,84,76,77,83,83,80,0,1,0,0,0]);
  new DataView(bytes.buffer).setUint32(12,0xe2088235,true);
  bytes.set([10,0,0,0,0,0,0,15],32);
  return bytes;
}
export function ntlmChallenge(token) {
  if (!token || token.length < 48 || token.length > 16384 ||
      ![78,84,76,77,83,83,80,0,2,0,0,0].every((byte,index) => token[index] === byte))
    throw Error('Expected an NTLM challenge');
  const view = new DataView(token.buffer,token.byteOffset,token.byteLength);
  const flags = view.getUint32(20,true);
  const required = 0x00880231; // Unicode, sign, seal, NTLM, extended security, target info.
  if ((flags & required) !== required) throw Error('Server omitted required NTLM session security');
  const length = view.getUint16(40,true), maximum = view.getUint16(42,true), offset = view.getUint32(44,true);
  if (length > maximum || offset < 48 || offset + length > token.length) throw Error('Invalid NTLM target info');
  const info = token.slice(offset,offset + length);
  let ended = false;
  for (let at = 0; at < info.length;) {
    if (at + 4 > info.length) throw Error('Truncated NTLM target-info header');
    const id = info[at] + info[at+1]*256, size = info[at+2] + info[at+3]*256;
    at += 4;
    if (at + size > info.length) throw Error('Truncated NTLM target-info value');
    if (id === 0) { if (size || at !== info.length) throw Error('Invalid NTLM target-info terminator'); ended = true; break; }
    at += size;
  }
  if (!ended) throw Error('Unterminated NTLM target info');
  return {flags, challenge:token.slice(24,32), targetInfo:info};
}
