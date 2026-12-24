// MS-RDPBCGR 2.2.13.1: server redirection, accepted only inside the already
// authenticated broker connection. Never log this object: it owns credentials.
// https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-rdpbcgr/df3d59e6-30a8-4a36-bd2d-9d11bcd96c3e
import {decodeBase64} from '../../../../js/base64-decode.js';
import {fields, only} from './credssp.mjs';

class Reader {
  constructor(bytes) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    this.offset = 0;
  }
  take(size) {
    if (!Number.isInteger(size) || size < 0 || size > this.bytes.length - this.offset)
      throw Error('Truncated RDP redirection field');
    const value = this.bytes.subarray(this.offset, this.offset + size);
    this.offset += size;
    return value;
  }
  uint32() { const offset = this.offset; this.take(4); return this.view.getUint32(offset, true); }
  field() { return this.take(this.uint32()); }
}

function unicode(bytes, terminated = true) {
  if (bytes.length % 2 || !bytes.length) throw Error('Invalid RDP redirection Unicode');
  let end = bytes.length;
  if (bytes[end - 2] === 0 && bytes[end - 1] === 0) end -= 2;
  else if (terminated) throw Error('Unterminated RDP redirection Unicode');
  let value = '';
  for (let index = 0; index < end; index += 2) {
    const code = bytes[index] | bytes[index + 1] << 8;
    if (!code) throw Error('Embedded terminator in RDP redirection Unicode');
    value += String.fromCharCode(code);
  }
  return value;
}

function targetCertificate(bytes) {
  const reader = new Reader(decodeBase64(unicode(bytes, false)));
  let certificate;
  while (reader.offset < reader.bytes.length) {
    const type = reader.uint32(), encoding = reader.uint32(), data = reader.field();
    if (type !== 32) continue; // Other certificate-store metadata is not a certificate.
    if (encoding !== 1 || certificate) throw Error('Unsupported RDP target certificate container');
    const parts = fields(only(data, 0x30));
    if (parts.length !== 3 || parts[0].tag !== 0x30 || parts[1].tag !== 0x30 || parts[2].tag !== 3)
      throw Error('Invalid RDP target certificate');
    certificate = data.slice();
  }
  if (!certificate) throw Error('Missing RDP target certificate');
  return certificate;
}

export function clearRedirectionCredentials(redirection) {
  redirection?.password?.fill(0);
  redirection?.guid?.fill(0);
}

export function parseServerRedirection(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 12 || bytes.length > 65536)
    throw Error('Invalid RDP redirection packet');
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const length = header.getUint16(2, true);
  // Enhanced redirection may append one wrapper padding byte outside length.
  if (header.getUint16(0, true) !== 0x400 || length < 12 ||
      (bytes.length !== length && bytes.length !== length + 1))
    throw Error('Invalid RDP redirection header');
  const reader = new Reader(bytes.subarray(4, length));
  const sessionId = reader.uint32(), flags = reader.uint32();
  if (flags & ~0x1fbff) throw Error('Unsupported RDP redirection flags');
  const result = {sessionId, flags, username:'', domain:'', password:new Uint8Array(),
    guid:new Uint8Array(), certificate:new Uint8Array(), routingToken:new Uint8Array(),
    targetAddresses:[], noRedirect:!!(flags & 0x80), encryptedPassword:!!(flags & 0x4000)};
  try {
    if (flags & 1) result.targetAddress = unicode(reader.field());
    if (flags & 2) result.routingToken = reader.field().slice();
    if (flags & 4) result.username = unicode(reader.field());
    if (flags & 8) result.domain = unicode(reader.field());
    if (flags & 0x10) result.password = reader.field().slice();
    if (flags & 0x100) result.targetFqdn = unicode(reader.field());
    if (flags & 0x200) result.targetNetBiosName = unicode(reader.field());
    if (flags & 0x1000) {
      reader.field();
      throw Error('RDP TSV redirection is not supported');
    }
    if (flags & 0x8000) {
      result.guid = reader.field().slice();
      if (decodeBase64(unicode(result.guid, false)).length !== 16)
        throw Error('Invalid RDP redirection GUID');
    }
    if (flags & 0x10000) result.certificate = targetCertificate(reader.field());
    if (flags & 0x800) {
      const addresses = new Reader(reader.field()), count = addresses.uint32();
      if (count > 256) throw Error('Too many RDP redirection addresses');
      for (let index = 0; index < count; index++) result.targetAddresses.push(unicode(addresses.field()));
      if (addresses.offset !== addresses.bytes.length) throw Error('Invalid RDP redirection address list');
    }
    const remaining = reader.bytes.length - reader.offset;
    if (remaining !== 0 && remaining !== 8) throw Error('Invalid RDP redirection padding');
    if (flags & 0x40) throw Error('RDP smart-card redirection is not supported');
    return result;
  } catch (error) {
    clearRedirectionCredentials(result);
    throw error;
  }
}
