// Query-only name discovery. No authentication, metadata URL fetches, or sessions.
export function reverseName(address) { return address.split('.').reverse().join('.') + '.in-addr.arpa'; }
export function nameQuery(address, transaction, netbios = false) {
  const labels = netbios
    ? ['CK' + 'A'.repeat(30)] // Encoded wildcard '*' for NBSTAT node status.
    : reverseName(address).split('.');
  const bytes = [transaction >>> 8, transaction & 255, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0];
  for (const label of labels) bytes.push(label.length, ...Array.from(label, char => char.charCodeAt(0)));
  bytes.push(0, 0, netbios ? 33 : 12, netbios ? 0 : 128, 1);
  return new Uint8Array(bytes);
}
export function nameReply(bytes, address, transaction, netbios = false) {
  try {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes.length < 12 || view.getUint16(0) !== transaction ||
        !(view.getUint16(2) & 0x8000) || view.getUint16(2) & 15) return '';
    function name(start, depth = 0) {
      if (depth > 16) throw Error('DNS pointer loop');
      const labels = []; let offset = start, end;
      for (let count = 0; count < 128; count++) {
        const length = view.getUint8(offset++);
        if (!length) return {text:labels.join('.'), end:end ?? offset};
        if ((length & 0xc0) === 0xc0) {
          const target = ((length & 63) << 8) | view.getUint8(offset++);
          labels.push(name(target, depth + 1).text);
          return {text:labels.join('.'), end:offset};
        }
        if (length > 63 || offset + length > bytes.length) throw Error('Invalid DNS label');
        labels.push(String.fromCharCode(...bytes.slice(offset, offset + length)));
        offset += length;
      }
      throw Error('DNS name too long');
    }
    let offset = 12;
    for (let count = view.getUint16(4); count; count--) offset = name(offset).end + 4;
    const count = view.getUint16(6) + view.getUint16(8) + view.getUint16(10);
    for (let index = 0; index < count; index++) {
      const owner = name(offset); offset = owner.end;
      const type = view.getUint16(offset), length = view.getUint16(offset + 8);
      offset += 10;
      const end = offset + length;
      if (end > bytes.length) return '';
      if (!netbios && type === 12 && owner.text.toLowerCase() === reverseName(address)) {
        const result = name(offset);
        if (result.end > end) return '';
        const value = result.text.replace(/\.$/, '');
        if (value.length <= 253 && /^[a-z0-9_.-]+$/i.test(value) && /[a-z]/i.test(value)) return value;
      }
      if (netbios && type === 33 && length > 0) {
        const names = bytes[offset];
        if (1 + names * 18 > length) return '';
        for (let index = 0; index < names; index++) {
          const start = offset + 1 + index * 18;
          // Unique workstation name (suffix 00), never the workgroup name.
          if (bytes[start + 15] || view.getUint16(start + 16) & 0x8000) continue;
          const value = String.fromCharCode(...bytes.slice(start, start + 15)).trim();
          if (value && /^[a-z0-9_ .-]+$/i.test(value)) return value;
        }
      }
      offset = end;
    }
  } catch (_) { /* Malformed unsolicited UDP replies are normal misses. */ }
  return '';
}
