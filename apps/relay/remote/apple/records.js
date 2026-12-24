// Apple's AES-CBC records retain separate IVs and sequence numbers in each
// direction. The SHA-1 trailer is required by the Apple wire protocol.
(() => {
  const {join, number, field, Fields, hash, equal} = window.RelayApple;
  async function key(bytes) { return crypto.subtle.importKey('raw', bytes, 'AES-CBC', false, ['encrypt', 'decrypt']); }
  async function decryptBlocks(key, iv, ciphertext) {
    // Web Crypto always removes PKCS#7 padding. Append one synthetic encrypted
    // padding block, so removal leaves Apple's unpadded plaintext intact.
    // Encrypting an empty message with the last ciphertext block as IV gives
    // exactly E(key, lastBlock XOR sixteen 0x10 bytes).
    const padding = new Uint8Array(await crypto.subtle.encrypt({name: 'AES-CBC', iv: ciphertext.slice(-16)}, key, new Uint8Array(0)));
    return new Uint8Array(await crypto.subtle.decrypt({name: 'AES-CBC', iv}, key, join(ciphertext, padding)));
  }
  class Records {
    constructor(wrapKey) {
      this.wrapKey = wrapKey; this.sent = this.received = 0;
    }
    checkOpen() { if (this.closed) throw Error('Apple record layer is closed'); }
    async rekey(payload) {
      this.checkOpen();
      if (payload.length !== 36) throw Error('Invalid Apple encryption setup');
      const wrapping = await key(this.wrapKey), zero = new Uint8Array(16);
      const nextKey = await decryptBlocks(wrapping, zero, payload.subarray(4, 20));
      const nextIV = await decryptBlocks(wrapping, zero, payload.subarray(20, 36));
      const nextCipher = await key(nextKey);
      if (this.closed) { nextKey.fill(0); nextIV.fill(0); this.checkOpen(); }
      this.wrapKey.fill(0); this.wrapKey = nextKey;
      this.key = nextCipher;
      this.sendIV = nextIV.slice(); this.receiveIV = nextIV;
      this.generation = new Fields(payload).number(4);
      // Counters belong to the session and survive rekey.
    }
    async encode(body) {
      this.checkOpen();
      if (!this.key || body.length > 65498 || this.sent > 0xffffffff) throw Error('Invalid Apple outgoing record');
      const length = Math.ceil((2 + body.length + 20) / 16) * 16;
      const plaintext = new Uint8Array(length);
      plaintext.set(field(body, 2));
      plaintext.set(await hash('SHA-1', number(this.sent, 4), plaintext.subarray(0, -20)), length - 20);
      const encrypted = new Uint8Array(await crypto.subtle.encrypt({name: 'AES-CBC', iv: this.sendIV}, this.key, plaintext));
      this.checkOpen();
      // The protocol carries its own filler and digest, without PKCS#7.
      const ciphertext = encrypted.subarray(0, length);
      this.sendIV = ciphertext.slice(-16); this.sent++;
      return field(ciphertext, 2);
    }
    async decode(ciphertext) {
      this.checkOpen();
      if (!this.key || !ciphertext.length || ciphertext.length % 16 || this.received > 0xffffffff) throw Error('Invalid Apple encrypted record');
      const plaintext = await decryptBlocks(this.key, this.receiveIV, ciphertext);
      if (plaintext.length < 32) throw Error('Truncated Apple encrypted record');
      const integrity = await hash('SHA-1', number(this.received, 4), plaintext.subarray(0, -20));
      this.checkOpen();
      if (!equal(integrity, plaintext.subarray(-20))) throw Error('Apple record integrity check failed');
      const fields = new Fields(plaintext), length = fields.number(2);
      const filler = plaintext.length - 2 - length - 20;
      if (filler < 0 || filler > 15) throw Error('Invalid Apple record body length');
      this.receiveIV = ciphertext.slice(-16); this.received++;
      return fields.take(length);
    }
    close() {
      this.closed = true;
      this.wrapKey.fill(0); this.sendIV?.fill(0); this.receiveIV?.fill(0); this.key = null;
    }
  }
  window.RelayApple.Records = Records;
})();
