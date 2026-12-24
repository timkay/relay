// RFC 3711 AES-CM-256 / HMAC-SHA1-80. Keys arrive only over the authenticated
// Apple control channel. Media packets are authenticated before use.
(() => {
  const {join, number, equal} = window.RelayApple;
  const cryptoAPI = crypto.subtle;
  function counter(salt, source, index) {
    const bytes = new Uint8Array(16); bytes.set(salt);
    const view = new DataView(bytes.buffer);
    view.setUint32(4, view.getUint32(4) ^ source);
    for (let offset = 13; index && offset >= 8; offset--) {
      bytes[offset] ^= Number(index & 255n); index >>= 8n;
    }
    return bytes;
  }
  class MediaKeys {
    static async create(blob, control = false) {
      if (blob.length !== 46) throw Error('Invalid media key length');
      const master = await cryptoAPI.importKey('raw', blob.subarray(0, 32), 'AES-CTR', false, ['encrypt']);
      const derive = async (label, length) => {
        const iv = new Uint8Array(16); iv.set(blob.subarray(32)); iv[7] ^= label;
        return new Uint8Array(await cryptoAPI.encrypt({name: 'AES-CTR', counter: iv, length: 128}, master, new Uint8Array(length)));
      };
      const base = control ? 3 : 0;
      const [cipherBytes, authBytes, salt] = await Promise.all([derive(base, 32), derive(base + 1, 20), derive(base + 2, 14)]);
      const result = new MediaKeys(); result.salt = salt;
      result.cipher = await cryptoAPI.importKey('raw', cipherBytes, 'AES-CTR', false, ['encrypt', 'decrypt']);
      result.auth = await cryptoAPI.importKey('raw', authBytes, {name: 'HMAC', hash: 'SHA-1'}, false, ['sign']);
      cipherBytes.fill(0); authBytes.fill(0);
      return result;
    }
    async tag(bytes) { return new Uint8Array(await cryptoAPI.sign('HMAC', this.auth, bytes)).subarray(0, 10); }
    async crypt(bytes, source, index) {
      return new Uint8Array(await cryptoAPI.decrypt({name: 'AES-CTR', counter: counter(this.salt, source, index), length: 128}, this.cipher, bytes));
    }
  }
  class ReplayWindow {
    constructor() { this.highest = -1n; this.bits = 0n; }
    accept(index) {
      const ahead = index - this.highest;
      if (ahead > 0) {
        this.bits = ahead >= 128n ? 1n : ((this.bits << ahead) | 1n) & ((1n << 128n) - 1n);
        this.highest = index; return true;
      }
      const distance = -ahead;
      if (distance >= 128n || this.bits & (1n << distance)) return false;
      this.bits |= 1n << distance; return true;
    }
  }
  class MediaReceiver {
    constructor(keys, control = false) { this.keys = keys; this.control = control; this.sources = new Map(); }
    async decode(packet) {
      if (packet.length < 22 || packet[0] >>> 6 !== 2) return null;
      const view = new DataView(packet.buffer, packet.byteOffset, packet.length);
      const source = view.getUint32(this.control ? 4 : 8);
      let state = this.sources.get(source);
      if (!state) {
        if (this.sources.size >= 32) return null;
        state = new ReplayWindow(); this.sources.set(source, state);
      }
      let index, headerLength, ciphertextEnd;
      const authenticated = packet.subarray(0, -10);
      if (this.control) {
        const trailer = view.getUint32(packet.length - 14);
        index = BigInt(trailer & 0x7fffffff); headerLength = 8; ciphertextEnd = packet.length - 14;
        if (!equal(await this.keys.tag(authenticated), packet.subarray(-10)) || !state.accept(index)) return null;
        if (!(trailer & 0x80000000)) return {source, data: packet.subarray(0, -14)};
      } else {
        const sequence = view.getUint16(2);
        let rollover = state.highest < 0 ? 0n : state.highest >> 16n;
        if (state.highest >= 0) {
          const difference = sequence - Number(state.highest & 65535n);
          if (difference < -32768) rollover++;
          else if (difference > 32768 && rollover) rollover--;
        }
        if (rollover > 0xffffffffn) return null;
        const tag = await this.keys.tag(join(authenticated, number(Number(rollover), 4)));
        if (!equal(tag, packet.subarray(-10))) return null;
        index = rollover << 16n | BigInt(sequence);
        if (!state.accept(index)) return null;
        headerLength = 12 + (packet[0] & 15) * 4; ciphertextEnd = packet.length - 10;
        if (headerLength > ciphertextEnd) return null;
        if (packet[0] & 16) {
          if (headerLength + 4 > ciphertextEnd) return null;
          headerLength += 4 + view.getUint16(headerLength + 2) * 4;
        }
        if (headerLength > ciphertextEnd) return null;
      }
      let payload = await this.keys.crypt(packet.subarray(headerLength, ciphertextEnd), source, index);
      if (this.control) return {source, data: join(packet.subarray(0, 8), payload)};
      if (packet[0] & 32) {
        const padding = payload[payload.length - 1];
        if (!padding || padding > payload.length) return null;
        payload = payload.subarray(0, -padding);
      }
      return {source, sequence: Number(index), timestamp: view.getUint32(4), marker: !!(packet[1] & 128), type: packet[1] & 127, payload};
    }
  }
  // Apple's media peer expects PT=101 sender heartbeats as well as RTCP
  // receiver reports. This is a fixed protocol payload, never microphone audio.
  class MediaHeartbeat {
    constructor(keys, source) { this.keys = keys; this.source = source; this.index = 0n; }
    async encode() {
      const index = this.index++;
      if (index > 0xffffffffffffn) throw Error('Media heartbeat counter exhausted');
      const header = new Uint8Array(12), view = new DataView(header.buffer);
      header[0] = 128; header[1] = 101;
      view.setUint16(2, Number(index & 65535n));
      view.setUint32(4, Number(index * 480n & 0xffffffffn));
      view.setUint32(8, this.source);
      const payload = await this.keys.crypt(Uint8Array.of(0, 104, 52, 0), this.source, index);
      const body = join(header, payload);
      return join(body, await this.keys.tag(join(body, number(Number(index >> 16n), 4))));
    }
  }
  class MediaFeedback {
    constructor(keys, source) { this.keys = keys; this.source = source; this.index = 0; }
    async encode(bytes) {
      if (this.index >= 0x7fffffff) throw Error('Media feedback counter exhausted');
      const index = this.index++;
      const encrypted = await this.keys.crypt(bytes.subarray(8), this.source, BigInt(index));
      const body = join(bytes.subarray(0, 8), encrypted, number(index | 0x80000000, 4));
      return join(body, await this.keys.tag(body));
    }
  }
  Object.assign(window.RelayApple, {MediaKeys, MediaReceiver, MediaHeartbeat, MediaFeedback});
})();
