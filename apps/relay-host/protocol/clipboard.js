import {join, number, field, Fields, text, equal} from './bytes.js';
import {decodeStrictUTF8} from '../../../js/utf8.js';

const utf8 = text('public.utf8-plain-text');
const limit = 1048576;

// Relay sends a single plain-text flavor. Skip images and unknown archives
// without buffering them or losing the next input record.
export function clipboardTransfer(header, enabled) {
    const view = new DataView(header.buffer, header.byteOffset, 16);
    const expected = view.getUint32(8), remaining = view.getUint32(12);
    if (remaining > 64 * limit + 65536) throw Error('Clipboard archive exceeds limit');
    const accept = enabled && expected > 0 && expected <= limit && remaining <= limit + 1024;
    return {expected, remaining, bytes:accept ? new Uint8Array(remaining) : null};
}

export function clipboardText(transfer, inflate) {
    const archive = inflate(transfer.bytes, transfer.expected, true);
    if (archive.length !== transfer.expected) return null;
    const fields = new Fields(archive);
    if (fields.number(4) !== 1 || !equal(fields.field(4), utf8)) return null;
    fields.number(4);
    if (fields.number(4) !== 0) return null;
    const value = fields.field(4, limit - 64);
    return fields.remaining ? null : decodeStrictUTF8(value);
}

export function clipboardPacket(value) {
    if (typeof value !== 'string' || value.length > limit - 64) return null;
    const bytes = text(value);
    if (bytes.length > limit - 64) return null;
    const archive = join(number(1,4), field(utf8,4), number(0,8), field(bytes,4));
    // Stored DEFLATE blocks in a zlib stream ending in SYNC_FLUSH.
    const blocks = [Uint8Array.of(0x78, 1)];
    for (let offset = 0; offset < archive.length; offset += 65535) {
        const chunk = archive.subarray(offset, offset + 65535);
        const header = new Uint8Array(5), view = new DataView(header.buffer);
        view.setUint16(1, chunk.length, true);
        view.setUint16(3, chunk.length ^ 65535, true);
        blocks.push(header, chunk);
    }
    const compressed = join(...blocks, Uint8Array.of(0,0,0,255,255));
    return join(Uint8Array.of(0x1f), new Uint8Array(7), number(archive.length,4), field(compressed,4));
}
