import {join, number, equal} from './bytes.js';

// RFC 3711 AES-CM-256/HMAC-SHA1-80, with authenticated feedback replay checks.
export class MediaKeys {
    static async create(crypto, blob, control = false) {
        if (blob.length !== 46) throw Error('Invalid media key length');
        const master = blob.slice(0, 32);
        const derive = async (label, count) => {
            const iv = new Uint8Array(16); iv.set(blob.subarray(32)); iv[7] ^= label;
            return crypto.aesCtr(master, iv, new Uint8Array(count));
        };
        const base = control ? 3 : 0, keys = new MediaKeys(crypto);
        try {
            keys.cipher = await derive(base, 32);
            keys.authentication = await derive(base + 1, 20);
            keys.salt = await derive(base + 2, 14);
            return keys;
        } finally { master.fill(0); }
    }
    constructor(crypto) { this.crypto = crypto; this.highestControl = -1n; this.controlBits = 0n; }
    async crypt(bytes, source, index) {
        const iv = new Uint8Array(16); iv.set(this.salt);
        const view = new DataView(iv.buffer);
        view.setUint32(4, view.getUint32(4) ^ source);
        for (let offset = 13; offset >= 8; offset--) { iv[offset] ^= Number(index & 255n); index >>= 8n; }
        return this.crypto.aesCtr(this.cipher, iv, bytes);
    }
    async tag(...parts) { return (await this.crypto.hmacSha1(this.authentication, join(...parts))).subarray(0, 10); }
    async rtp(header, payload, index) {
        index = BigInt(index);
        if (header.length !== 12 || index < 0n || index > 0xffffffffffffn) throw Error('Invalid RTP packet');
        const view = new DataView(header.buffer, header.byteOffset, header.length);
        const encrypted = await this.crypt(payload, view.getUint32(8), index);
        return join(header, encrypted, await this.tag(header, encrypted, number(Number(index >> 16n), 4)));
    }
    async rtcp(packet, index) {
        if (packet.length < 8 || !Number.isInteger(index) || index < 0 || index > 0x7fffffff) throw Error('Invalid RTCP packet');
        const header = packet.subarray(0, 8), view = new DataView(header.buffer, header.byteOffset, 8);
        const encrypted = await this.crypt(packet.subarray(8), view.getUint32(4), BigInt(index));
        const count = number(index | 0x80000000, 4);
        return join(header, encrypted, count, await this.tag(header, encrypted, count));
    }
    async readRtcp(packet) {
        if (packet.length < 22 || packet[0] >>> 6 !== 2) return null;
        const end = packet.length - 10;
        if (!equal(await this.tag(packet.subarray(0, end)), packet.subarray(end))) return null;
        const view = new DataView(packet.buffer, packet.byteOffset, packet.length);
        const index = view.getUint32(end - 4), source = view.getUint32(4);
        if (this.controlSource !== undefined && source !== this.controlSource) return null;
        const count = BigInt(index & 0x7fffffff), ahead = count - this.highestControl;
        if (ahead > 0n) {
            this.controlBits = ahead >= 64n ? 1n : ((this.controlBits << ahead) | 1n) & 0xffffffffffffffffn;
            this.highestControl = count;
        } else {
            const distance = -ahead;
            if (distance >= 64n || this.controlBits & (1n << distance)) return null;
            this.controlBits |= 1n << distance;
        }
        this.controlSource = source;
        if (!(index & 0x80000000)) return packet.subarray(0, end - 4);
        return join(packet.subarray(0, 8), await this.crypt(packet.subarray(8, end - 4), source, count));
    }
    close() { this.cipher.fill(0); this.authentication.fill(0); this.salt.fill(0); }
}
