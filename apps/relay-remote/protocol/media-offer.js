import {Fields, equal, text} from './bytes.js';
import {MediaKeys} from './media-keys.js';

// Only the bounded plist/protobuf fields required for codec negotiation.
function descriptionData(bytes) {
    if (bytes.length < 40 || bytes.length > 65535 || !equal(bytes.subarray(0, 8), text('bplist00')))
        throw Error('Invalid media property list');
    const trailer = bytes.length - 32, view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    const offsetWidth = bytes[trailer + 6], referenceWidth = bytes[trailer + 7];
    const count = Number(view.getBigUint64(trailer + 8)), root = Number(view.getBigUint64(trailer + 16));
    const offsets = Number(view.getBigUint64(trailer + 24));
    if (offsetWidth < 1 || offsetWidth > 4 || referenceWidth < 1 || referenceWidth > 4 ||
        count < 1 || count > 128 || root < 0 || root >= count || offsets < 8 || offsets + count * offsetWidth > trailer)
        throw Error('Invalid media property-list table');
    function integer(at, width) {
        if (width < 1 || width > 4 || at < 8 || at + width > trailer) throw Error('Invalid media property-list integer');
        let value = 0;
        for (let index = 0; index < width; index++) value = value * 256 + bytes[at + index];
        return value;
    }
    function object(reference) {
        if (reference < 0 || reference >= count) throw Error('Invalid media property-list reference');
        const at = integer(offsets + reference * offsetWidth, offsetWidth);
        if (at < 8 || at >= offsets) throw Error('Invalid media property-list offset');
        return at;
    }
    function payload(at) {
        let size = bytes[at] & 15, start = at + 1;
        if (size === 15) {
            if (bytes[start] >>> 4 !== 1) throw Error('Invalid media property-list length');
            const width = 2 ** (bytes[start] & 15);
            size = integer(start + 1, width); start += 1 + width;
        }
        if (start + size > offsets) throw Error('Truncated media property-list payload');
        return {start, size};
    }
    const dictionary = object(root);
    if (bytes[dictionary] >>> 4 !== 13) throw Error('Missing media property-list dictionary');
    const {start, size} = payload(dictionary);
    if (size > 32 || start + size * referenceWidth * 2 > offsets) throw Error('Invalid media dictionary size');
    for (let index = 0; index < size; index++) {
        const name = object(integer(start + index * referenceWidth, referenceWidth));
        if (bytes[name] >>> 4 !== 5) throw Error('Invalid media dictionary key');
        const key = payload(name);
        if (equal(bytes.subarray(key.start, key.start + key.size), text('avcMediaStreamNegotiatorMediaBlob'))) {
            const value = object(integer(start + (size + index) * referenceWidth, referenceWidth));
            if (bytes[value] >>> 4 !== 4) throw Error('Invalid media description type');
            const data = payload(value);
            return bytes.subarray(data.start, data.start + data.size);
        }
    }
    throw Error('Missing media description');
}
function fields(bytes) {
    const reader = new Fields(bytes), result = [];
    function variable() {
        let value = 0n;
        for (let shift = 0n; shift <= 63n; shift += 7n) {
            const byte = reader.number(1);
            value |= BigInt(byte & 127) << shift;
            if (byte < 128) return value;
        }
        throw Error('Invalid protobuf integer');
    }
    while (reader.remaining) {
        if (result.length >= 1024) throw Error('Media protobuf exceeds field limit');
        const tag = variable(), kind = Number(tag & 7n), id = Number(tag >> 3n);
        if (kind === 0) result.push({id, data:Uint8Array.of(Number(variable() & 255n))});
        else if (kind === 2) result.push({id, data:reader.take(Number(variable()))});
        else throw Error('Unsupported media offer field');
    }
    return result;
}
function required(bytes, id, label) {
    const found = fields(bytes).find(item => item.id === id);
    if (!found) throw Error('Missing ' + label);
    return found.data;
}
export async function mediaOffer(crypto, inflate, bytes) {
    if (bytes.length < 220 || bytes[0] !== 0x1c) throw Error('Invalid media offer');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    const audioLength = view.getUint16(10), videoLength = view.getUint16(12);
    if (bytes.length !== 220 + audioLength + videoLength) throw Error('Invalid media offer size');
    const description = await inflate(descriptionData(bytes.subarray(220 + audioLength)), 1048576);
    if (description.length > 1048576) throw Error('Inflated media offer exceeds limit');
    const stream = required(description, 5, 'video offer');
    const bank = required(stream, 3, 'codec bank');
    if (!equal(required(bank, 1, 'codec identifier'), Uint8Array.of(123)))
        throw Error('Android host currently requires H.264; select H.264 in Relay');
    const receive = bytes.subarray(174 + audioLength, 220 + audioLength);
    return {
        send:await MediaKeys.create(crypto, receive),
        reports:await MediaKeys.create(crypto, receive, true),
        feedback:await MediaKeys.create(crypto, bytes.subarray(128 + audioLength, 174 + audioLength), true),
    };
}
