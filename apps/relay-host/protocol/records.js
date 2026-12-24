import {join, number, field, Fields, equal} from './bytes.js';

// No-padding CBC operations belong to the OS crypto adapter. Record framing,
// independent directional IVs, sequence numbers and integrity live here.
export class Records {
    static async create(crypto, wrapKey) {
        const records = new Records(crypto);
        records.key = await crypto.random(16);
        records.sendIV = await crypto.random(16);
        records.receiveIV = records.sendIV.slice();
        try {
            const zero = new Uint8Array(16);
            records.setup = join(number(1, 4),
                await crypto.aesCbcEncrypt(wrapKey, zero, records.key),
                await crypto.aesCbcEncrypt(wrapKey, zero, records.sendIV));
            return records;
        } finally { wrapKey.fill(0); }
    }
    constructor(crypto) { this.crypto = crypto; this.sent = this.received = 0; }
    checkOpen() { if (this.closed) throw Error('Control records are closed'); }
    async encode(body) {
        this.checkOpen();
        if (body.length > 65498 || this.sent > 0xffffffff) throw Error('Invalid outgoing control record');
        const length = Math.ceil((2 + body.length + 20) / 16) * 16;
        const plain = new Uint8Array(length);
        plain.set(field(body, 2));
        plain.set(await this.crypto.hash('SHA-1', number(this.sent, 4), plain.subarray(0, -20)), length - 20);
        const encrypted = await this.crypto.aesCbcEncrypt(this.key, this.sendIV, plain);
        this.checkOpen();
        this.sendIV = encrypted.slice(-16); this.sent++;
        return field(encrypted, 2);
    }
    async decode(encrypted) {
        this.checkOpen();
        if (encrypted.length < 32 || encrypted.length > 65535 || encrypted.length % 16 || this.received > 0xffffffff)
            throw Error('Invalid encrypted control record');
        const plain = await this.crypto.aesCbcDecrypt(this.key, this.receiveIV, encrypted);
        const digest = await this.crypto.hash('SHA-1', number(this.received, 4), plain.subarray(0, -20));
        this.checkOpen();
        if (!equal(digest, plain.subarray(-20))) throw Error('Control record integrity failed');
        const fields = new Fields(plain), count = fields.number(2);
        if (plain.length - count - 22 < 0 || plain.length - count - 22 > 15) throw Error('Invalid control record length');
        this.receiveIV = encrypted.slice(-16); this.received++;
        return fields.take(count);
    }
    close() {
        this.closed = true;
        this.key?.fill(0); this.sendIV?.fill(0); this.receiveIV?.fill(0);
    }
}
