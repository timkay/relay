// MS-RDPBCGR 2.2.14 and 3.2.5.14. The session supplies the MCS message
// channel and basic security header; this module handles their payload only.
// https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-rdpbcgr/16ffa852-8aa7-481c-99a0-36c1a9a198f6
const MAX_UINT32 = 0xffffffff;

function unsigned(value, maximum, name) {
  if (!Number.isInteger(value) || value < 0 || value > maximum)
    throw new Error(`RDP network auto-detect: invalid ${name}`);
  return value;
}

function response(length, sequence, type) {
  const bytes = new Uint8Array(length);
  const view = new DataView(bytes.buffer);
  bytes[0] = length;
  bytes[1] = 1;
  view.setUint16(2, unsigned(sequence, 0xffff, 'sequence'), true);
  view.setUint16(4, type, true);
  return bytes;
}

// Optional auto-reconnect shortcut. Normal connections measure afresh rather
// than claiming a cached network measurement that they do not have.
export function networkCharacteristicsSync(sequence, bandwidth, rtt) {
  const bytes = response(14, sequence, 0x0018);
  const view = new DataView(bytes.buffer);
  view.setUint32(6, unsigned(bandwidth, MAX_UINT32, 'bandwidth'), true);
  view.setUint32(10, unsigned(rtt, MAX_UINT32, 'RTT'), true);
  return bytes;
}

export class NetworkAutoDetect {
  constructor({send, event, now = Date.now}) {
    this.send = send;
    this.event = event;
    this.now = now;
    this.measurement = null;
  }

  time() {
    const value = this.now();
    if (!Number.isFinite(value))
      throw new Error('RDP network auto-detect: invalid clock');
    return value;
  }

  // Call for other incoming channel/fast-path data, excluding any security
  // header. receive() counts its own message, so callers must not count it too.
  receivedData(length) {
    unsigned(length, MAX_UINT32, 'received length');
    if (this.measurement?.continuous) this.count(length);
  }

  count(length) {
    // Wire counters are uint32. Saturate rather than wrap on a long interval.
    this.measurement.bytes = Math.min(MAX_UINT32, this.measurement.bytes + length);
  }

  receive(bytes) {
    if (!(bytes instanceof Uint8Array) || bytes.length < 6)
      throw new Error('RDP network auto-detect: truncated request');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const sequence = view.getUint16(2, true);
    const type = view.getUint16(4, true);
    if (bytes[1] !== 0)
      throw new Error('RDP network auto-detect: expected request header');

    let headerLength;
    switch (type) {
      case 0x0001: case 0x1001: // RTT measurement.
      case 0x0014: case 0x1014: // Continuous/connect-time bandwidth start.
      case 0x0429:             // Continuous bandwidth stop.
        headerLength = 6;
        break;
      case 0x0002: case 0x002b: // Bandwidth payload/connect-time stop.
        headerLength = 8;
        break;
      case 0x0840: case 0x0880:
        headerLength = 14;
        break;
      case 0x08c0:
        headerLength = 18;
        break;
      default:
        // UDP multitransport is not advertised by this TCP client.
        throw new Error(`RDP network auto-detect: unsupported request 0x${type.toString(16)}`);
    }
    if (bytes[0] !== headerLength || bytes.length < headerLength)
      throw new Error('RDP network auto-detect: invalid header length');
    const payloadLength = headerLength === 8 ? view.getUint16(6, true) : 0;
    if (bytes.length !== headerLength + payloadLength)
      throw new Error('RDP network auto-detect: invalid payload length');

    if (type === 0x0014 || type === 0x1014) {
      // A new start intentionally replaces an unfinished measurement.
      this.measurement = {continuous:type === 0x0014, started:this.time(), bytes:0};
      return;
    }
    if (type === 0x0002 || type === 0x002b || type === 0x0429) {
      if (!this.measurement)
        throw new Error('RDP network auto-detect: bandwidth data without start');
      if ((type === 0x002b && this.measurement.continuous) ||
          (type === 0x0429 && !this.measurement.continuous))
        throw new Error('RDP network auto-detect: mismatched bandwidth stop');
    }

    if (this.measurement?.continuous) this.count(bytes.length);
    else if (type === 0x0002 || type === 0x002b) this.count(bytes.length);

    if (type === 0x0001 || type === 0x1001) {
      this.send(response(6, sequence, 0));
    } else if (type === 0x002b || type === 0x0429) {
      const elapsed = Math.min(MAX_UINT32,
        Math.max(0, Math.floor(this.time() - this.measurement.started)));
      const reply = response(14, sequence, type === 0x002b ? 0x0003 : 0x000b);
      const replyView = new DataView(reply.buffer);
      replyView.setUint32(6, elapsed, true);
      replyView.setUint32(10, this.measurement.bytes, true);
      this.measurement = null;
      this.send(reply);
    } else if (type === 0x0840 || type === 0x0880 || type === 0x08c0) {
      const metrics = {stage:'network-characteristics', sequence};
      if (type !== 0x0880) metrics.baseRTT = view.getUint32(6, true);
      if (type !== 0x0840) metrics.bandwidth = view.getUint32(type === 0x08c0 ? 10 : 6, true);
      metrics.averageRTT = view.getUint32(headerLength - 4, true);
      this.lastResult = {...metrics, time:this.time()};
      this.event?.(metrics);
    }
  }
}
