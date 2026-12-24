// Shared by the real RDP adapter and its native-runtime live probe.
import {randomBytes} from '../../../../js/secure-random/random.js';
import {MD5,SHA256,SHA384,SHA512} from '../../../../js/command-line/lib/hash.js';

function hash(name,bytes) {
  const Type = {md5:MD5,sha256:SHA256,sha384:SHA384,sha512:SHA512}[name];
  if (!Type) throw Error('Unsupported RDP certificate digest: ' + name);
  const digest = new Type();
  digest.update(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset + bytes.byteLength));
  return Uint8Array.from(digest.digest().match(/../g),pair => parseInt(pair,16));
}
function hmac(key,bytes) {
  if (key.length > 64) key = hash('md5',key);
  const inner = new Uint8Array(64 + bytes.length), outer = new Uint8Array(80);
  inner.fill(0x36,0,64); outer.fill(0x5c,0,64);
  for (let index = 0; index < key.length; index++) { inner[index] ^= key[index]; outer[index] ^= key[index]; }
  inner.set(bytes,64); outer.set(hash('md5',inner),64);
  const result = hash('md5',outer);
  inner.fill(0); outer.fill(0);
  return result;
}


export const rdpCrypto = {hash,hmac,random:randomBytes};
