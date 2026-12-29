import {encodeText} from '../../../js/nicotine/encode-text.js';

// Bounded big-endian fields used by the remote-host wire protocols.
export function join(...parts) {
    const bytes = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
    let offset = 0;
    for (const part of parts) { bytes.set(part, offset); offset += part.length; }
    return bytes;
}
export function number(value, width) {
    const bytes = new Uint8Array(width), view = new DataView(bytes.buffer);
    if (width === 1) view.setUint8(0, value);
    else if (width === 2) view.setUint16(0, value);
    else if (width === 4) view.setUint32(0, value);
    else if (width === 8) view.setBigUint64(0, BigInt(value));
    else throw Error('Unsupported integer width');
    return bytes;
}
export const text = value => new Uint8Array(encodeText(value));
export const field = (bytes, width) => join(number(bytes.length, width), bytes);
export function equal(left, right) {
    if (left.length !== right.length) return false;
    let difference = 0;
    for (let index = 0; index < left.length; index++) difference |= left[index] ^ right[index];
    return difference === 0;
}
export class Fields {
    constructor(bytes) { this.bytes = bytes; this.offset = 0; }
    get remaining() { return this.bytes.length - this.offset; }
    take(length) {
        if (!Number.isSafeInteger(length) || length < 0 || length > this.remaining) throw Error('Truncated protocol field');
        const bytes = this.bytes.subarray(this.offset, this.offset + length);
        this.offset += length;
        return bytes;
    }
    number(width) {
        const bytes = this.take(width), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
        if (width === 1) return view.getUint8(0);
        if (width === 2) return view.getUint16(0);
        if (width === 4) return view.getUint32(0);
        if (width === 8) return view.getBigUint64(0);
        throw Error('Unsupported integer width');
    }
    field(width, maximum = 16384) {
        const length = this.number(width);
        if (length > maximum) throw Error('Protocol field exceeds limit');
        return this.take(length);
    }
}
export function integer(bytes) {
    let value = 0n;
    for (const byte of bytes) value = value << 8n | BigInt(byte);
    return value;
}
export function padded(value, length) {
    if (value < 0n) throw Error('Negative protocol integer');
    const bytes = new Uint8Array(length);
    for (let index = length - 1; index >= 0; index--) { bytes[index] = Number(value & 255n); value >>= 8n; }
    if (value) throw Error('Protocol integer exceeds field width');
    return bytes;
}
export function power(base, exponent, modulus) {
    let result = 1n;
    while (exponent) {
        if (exponent & 1n) result = result * base % modulus;
        base = base * base % modulus; exponent >>= 1n;
    }
    return result;
}
