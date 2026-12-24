import {join, number} from './bytes.js';

// MediaCodec access units are Annex B, with length-prefixed AVC also accepted.
export function nalUnits(bytes) {
    const starts = [];
    // Both Annex B prefixes end in 00 00 01. Let the typed array scan for
    // candidates. The next possible terminator is at least three bytes away.
    for (let i = bytes.indexOf(1, 2); i !== -1; i = bytes.indexOf(1, i + 3)) {
        if (bytes[i - 1] || bytes[i - 2]) continue;
        const length = i >= 3 && bytes[i - 3] === 0 ? 4 : 3;
        starts.push({offset:i + 1 - length, length});
    }
    if (starts.length && starts[0].offset === 0) return starts.flatMap((start, index) => {
        const end = starts[index + 1]?.offset ?? bytes.length;
        return end > start.offset + start.length ? [bytes.subarray(start.offset + start.length, end)] : [];
    });
    const result = [], view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    for (let offset = 0; offset < bytes.length;) {
        if (offset + 4 > bytes.length) throw Error('Truncated AVC unit length');
        const count = view.getUint32(offset); offset += 4;
        if (!count || offset + count > bytes.length) throw Error('Invalid AVC unit length');
        result.push(bytes.subarray(offset, offset + count)); offset += count;
    }
    return result;
}
export class VideoPackets {
    constructor(keys, send, state) {
        this.keys = keys; this.send = send; this.state = state;
        this.parameters = []; this.lastReport = 0;
    }
    static async state(crypto) {
        const bytes = await crypto.random(6), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
        return {source:view.getUint32(0), index:BigInt(view.getUint16(4)), packets:0, octets:0, reportIndex:0};
    }
    async nal(unit, timestamp, marker) {
        const fragment = unit.length > 1100;
        for (let offset = fragment ? 1 : 0; offset < unit.length;) {
            const count = Math.min(fragment ? 1098 : 1100, unit.length - offset);
            const end = offset + count === unit.length;
            const payload = fragment ? join(Uint8Array.of((unit[0] & 224) | 28,
                (unit[0] & 31) | (offset === 1 ? 128 : 0) | (end ? 64 : 0)), unit.subarray(offset, offset + count)) : unit;
            const header = join(Uint8Array.of(128, 123 | (marker && end ? 128 : 0)),
                number(Number(this.state.index & 65535n), 2), number(timestamp, 4), number(this.state.source, 4));
            await this.send(await this.keys.send.rtp(header, payload, this.state.index));
            this.state.index++; this.state.packets++; this.state.octets += payload.length; offset += count;
        }
    }
    async picture(bytes, presentationTimeUs, configuration = false) {
        const units = nalUnits(bytes);
        if (configuration) { this.parameters = units.map(unit => unit.slice()); return; }
        const picture = units.some(unit => (unit[0] & 31) === 5) && !units.some(unit => (unit[0] & 31) === 7)
            ? [...this.parameters, ...units] : units;
        const timestamp = Number(BigInt(presentationTimeUs) * 90n / 1000n & 0xffffffffn);
        for (let index = 0; index < picture.length; index++) await this.nal(picture[index], timestamp, index === picture.length - 1);
        await this.report(timestamp);
    }
    async report(timestamp, now = Date.now()) {
        if (now - this.lastReport < 1000) return;
        this.lastReport = now;
        const packet = join(Uint8Array.of(128, 200, 0, 6), number(this.state.source, 4),
            number(Math.floor(now / 1000) + 2208988800, 4), number(Math.floor(now % 1000 * 4294967296 / 1000), 4),
            number(timestamp, 4), number(this.state.packets, 4), number(this.state.octets, 4));
        await this.send(await this.keys.reports.rtcp(packet, this.state.reportIndex++));
    }
}
