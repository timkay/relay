// RSA-AES primitives using the WebView's installed cryptographic implementation.
// Web Crypto lacks RSA encryption with PKCS#1 v1.5 padding and AES-EAX. RSA
// modular arithmetic supplies that padding; AES and hashes remain in Web Crypto.
(() => {
  const subtle = () => {
    if (!crypto.subtle) throw Error('RSA-AES requires Web Crypto in this viewer');
    return crypto.subtle;
  };
  function join(...parts) {
    const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
    let offset = 0;
    for (const part of parts) { bytes.set(part, offset); offset += part.length; }
    return bytes;
  }
  function number(value, length) {
    const bytes = new Uint8Array(length);
    for (let index = length - 1; index >= 0; index--) { bytes[index] = Number(value & 255n); value >>= 8n; }
    if (value) throw Error('RSA integer exceeds key size');
    return bytes;
  }
  function integer(bytes) {
    let value = 0n;
    for (const byte of bytes) value = (value << 8n) | BigInt(byte);
    return value;
  }
  function power(value, exponent, modulus) {
    let result = 1n;
    value %= modulus;
    while (exponent) {
      if (exponent & 1n) result = result * value % modulus;
      value = value * value % modulus; exponent >>= 1n;
    }
    return result;
  }
  function inverse(value, modulus) {
    let old = modulus, current = value, left = 0n, right = 1n;
    while (current) {
      const quotient = old / current;
      [old, current] = [current, old - quotient * current];
      [left, right] = [right, left - quotient * right];
    }
    return old === 1n ? (left % modulus + modulus) % modulus : null;
  }
  function decodeBase64(text) {
    const padded = text.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(text.length / 4) * 4, '=');
    return Uint8Array.from(atob(padded), character => character.charCodeAt(0));
  }
  function equal(left, right) {
    if (left.length !== right.length) return false;
    let difference = 0;
    for (let index = 0; index < left.length; index++) difference |= left[index] ^ right[index];
    return difference === 0;
  }
  async function digest(algorithm, bytes) { return new Uint8Array(await subtle().digest(algorithm, bytes)); }
  class RSAKey {
    constructor(modulus, exponent, privateExponent) {
      this.size = modulus.length;
      this.n = integer(modulus); this.e = integer(exponent); this.d = privateExponent;
      if (!(this.n & 1n) || this.e < 3n || !(this.e & 1n) || this.e >= this.n) throw Error('Invalid RSA server key');
      this.publicBytes = join(number(BigInt(this.size * 8), 4), modulus, number(this.e, this.size));
    }
    static async create() {
      const keys = await subtle().generateKey({name: 'RSA-OAEP', modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256'}, true, ['encrypt', 'decrypt']);
      const key = await subtle().exportKey('jwk', keys.privateKey);
      return new RSAKey(decodeBase64(key.n), decodeBase64(key.e), integer(decodeBase64(key.d)));
    }
    encrypt(message) {
      if (message.length > this.size - 11) throw Error('RSA challenge exceeds key size');
      const padded = new Uint8Array(this.size);
      padded[1] = 2;
      const end = this.size - message.length - 1;
      crypto.getRandomValues(padded.subarray(2, end));
      for (let index = 2; index < end; index++) {
        while (!padded[index]) crypto.getRandomValues(padded.subarray(index, index + 1));
      }
      padded.set(message, end + 1);
      return number(power(integer(padded), this.e, this.n), this.size);
    }
    decrypt(ciphertext) {
      if (ciphertext.length !== this.size || integer(ciphertext) >= this.n) throw Error('Invalid RSA challenge');
      // Blind private-key arithmetic so a remote peer cannot correlate timings
      // with the private exponent. This key is ephemeral for one connection.
      let blind, unblind;
      do {
        blind = integer(crypto.getRandomValues(new Uint8Array(this.size))) % this.n;
        unblind = inverse(blind, this.n);
      } while (!unblind);
      const blinded = integer(ciphertext) * power(blind, this.e, this.n) % this.n;
      const padded = number(power(blinded, this.d, this.n) * unblind % this.n, this.size);
      let end = 2;
      while (end < padded.length && padded[end]) end++;
      if (padded[0] !== 0 || padded[1] !== 2 || end < 10 || end === padded.length) throw Error('Invalid RSA challenge padding');
      return padded.slice(end + 1);
    }
    close() { this.d = null; }
  }
  function doubled(block) {
    const output = new Uint8Array(16);
    let carry = 0;
    for (let index = 15; index >= 0; index--) {
      output[index] = (block[index] << 1) | carry; carry = block[index] >>> 7;
    }
    if (carry) output[15] ^= 0x87;
    return output;
  }
  class EAX {
    static async create(key) {
      const cipher = new EAX();
      cipher.counter = new Uint8Array(16);
      cipher.cbc = await subtle().importKey('raw', key, 'AES-CBC', false, ['encrypt']);
      cipher.ctr = await subtle().importKey('raw', key, 'AES-CTR', false, ['encrypt', 'decrypt']);
      const block = new Uint8Array(await subtle().encrypt({name: 'AES-CBC', iv: new Uint8Array(16)}, cipher.cbc, new Uint8Array(16))).slice(0, 16);
      cipher.k1 = doubled(block); cipher.k2 = doubled(cipher.k1);
      return cipher;
    }
    async mac(domain, data) {
      const length = 16 + data.length, padded = new Uint8Array(Math.ceil(length / 16) * 16);
      padded[15] = domain; padded.set(data, 16);
      const complete = length % 16 === 0;
      if (!complete) padded[length] = 128;
      const key = complete ? this.k1 : this.k2;
      for (let index = 0; index < 16; index++) padded[padded.length - 16 + index] ^= key[index];
      const encrypted = new Uint8Array(await subtle().encrypt({name: 'AES-CBC', iv: new Uint8Array(16)}, this.cbc, padded));
      // Web Crypto appends a PKCS#7 padding block; use the preceding CBC block.
      return encrypted.slice(encrypted.length - 32, encrypted.length - 16);
    }
    advance() {
      for (let index = 0; index < 16; index++) { this.counter[index]++; if (this.counter[index]) return; }
      throw Error('RSA-AES nonce exhausted');
    }
    async tag(nonce, header, encrypted) {
      const [associated, message] = await Promise.all([this.mac(1, header), this.mac(2, encrypted)]);
      return message.map((byte, index) => byte ^ nonce[index] ^ associated[index]);
    }
    async encrypt(message) {
      const header = number(BigInt(message.length), 2), nonce = await this.mac(0, this.counter);
      const encrypted = new Uint8Array(await subtle().encrypt({name: 'AES-CTR', counter: nonce, length: 128}, this.ctr, message));
      const tag = await this.tag(nonce, header, encrypted);
      this.advance();
      return join(header, encrypted, tag);
    }
    async decrypt(header, ciphertext) {
      const encrypted = ciphertext.subarray(0, ciphertext.length - 16), supplied = ciphertext.subarray(ciphertext.length - 16);
      const nonce = await this.mac(0, this.counter), expected = await this.tag(nonce, header, encrypted);
      if (!equal(supplied, expected)) throw Error('RSA-AES record authentication failed');
      const message = new Uint8Array(await subtle().decrypt({name: 'AES-CTR', counter: nonce, length: 128}, this.ctr, encrypted));
      this.advance();
      return message;
    }
    close() { this.cbc = this.ctr = null; this.counter.fill(0); }
  }
  window.RelayVNCAuth = {join, number, integer, equal, digest, RSAKey, EAX};
})();
