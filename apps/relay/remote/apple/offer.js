// Minimal binary-plist/protobuf writer for Apple's media offer. No downloaded
// executable code or encoded templates; every advertised field is visible here.
(() => {
  const {join, text, number} = window.RelayApple;
  function varint(value) {
    value = BigInt(value); const bytes = [];
    do { bytes.push(Number(value & 127n) | (value > 127n ? 128 : 0)); value >>= 7n; } while (value);
    return new Uint8Array(bytes);
  }
  const integer = (id, value) => join(varint(id << 3), varint(value));
  const data = (id, bytes) => join(varint(id << 3 | 2), varint(bytes.length), bytes);
  function plist(values) {
    const objects = [], references = [];
    const sized = (type, bytes) => bytes.length < 15 ? join(number(type | bytes.length, 1), bytes)
      : join(number(type | 15, 1), number(0x12, 1), number(bytes.length, 4), bytes);
    for (const [key, value] of Object.entries(values)) {
      references.push(objects.length); objects.push(sized(0x50, text(key)));
      references.push(objects.length);
      objects.push(typeof value === 'number' ? join(number(0x12, 1), number(value, 4))
        : sized(typeof value === 'string' ? 0x50 : 0x40, typeof value === 'string' ? text(value) : value));
    }
    const root = objects.length, count = references.length / 2;
    const dictionary = new Uint8Array(1 + references.length); dictionary[0] = 0xd0 | count;
    for (let index = 0; index < count; index++) {
      dictionary[1 + index] = references[index * 2]; dictionary[1 + count + index] = references[index * 2 + 1];
    }
    objects.push(dictionary);
    let offset = 8; const offsets = [];
    for (const object of objects) { offsets.push(number(offset, 4)); offset += object.length; }
    const trailer = new Uint8Array(32), view = new DataView(trailer.buffer);
    trailer[6] = 4; trailer[7] = 1;
    view.setBigUint64(8, BigInt(objects.length)); view.setBigUint64(16, BigInt(root)); view.setBigUint64(24, BigInt(offset));
    return join(text('bplist00'), ...objects, ...offsets, trailer);
  }
  async function compress(bytes) {
    const stream = new CompressionStream('deflate'), writer = stream.writable.getWriter();
    const result = new Response(stream.readable).arrayBuffer();
    await writer.write(bytes); await writer.close();
    return new Uint8Array(await result);
  }
  async function offer(video, source, callID, codec, audioEnabled) {
    let description;
    if (video) {
      const resolution = id => join(integer(1, 1), integer(2, id), integer(3, 50115), integer(4, 0));
      // Apple's bank 123 yields H.264 4:2:0; bank 100 yields HEVC 4:4:4.
      // Offer only the selected codec, with one picture and no LTR extension.
      const bank = codec === 'H.264'
        ? join(integer(1, 123), ...[1, 2, 1, 2].map(id => data(2, resolution(id))),
          data(3, text('FLS;MS:-1;LF:-1;CABAC;POS:0;EOD:1;HTS:2;RR:3;AR:16/9,5/8;XR:16/9,5/8;')), integer(4, 1))
        : join(integer(1, 100), data(2, resolution(1)), data(2, resolution(2)),
          data(3, text('FLS;LF:-1;POS:5;EOD:1;HTS:2;RR:3;POSE:4;AR:16/9,5/8;XR:16/9,5/8;')), integer(4, 14));
      description = data(5, join(integer(1, source), integer(2, 1), data(3, bank),
        integer(6, 1), integer(7, 0), integer(8, 63), integer(9, 1), integer(12, 1)));
    } else {
      // Audio negotiation is mandatory; a bitrate below the lowest tier asks
      // the Mac not to transmit audio when local playback is unavailable.
      // This does not control the Mac's local output routing.
      description = data(3, join(integer(1, source), integer(2, 0), integer(3, 0), integer(4, audioEnabled ? 24191 : 1000), integer(5, 0), integer(6, 0)));
    }
    const tiers = [[0,40000000,12288],[0,6000000,131072],[4074,0,16384],[16,4100],
      [0,75000000,524288],[0,20000000,98304],[4,6500],[0,60000000,262144],[1,299],[0,100000000,1048576]];
    const blob = join(integer(1, 1), integer(2, 1), description, data(6, text('Relay')), integer(8, 0),
      ...tiers.map(tier => data(9, join(...tier.map((value, index) => integer(index + 1, value))))),
      integer(13, BigInt(Date.now()) * 1000000n), integer(14, 2), integer(16, 0), integer(18, 1));
    return plist({avcMediaStreamOptionRemoteEndpointInfo: join(integer(1, 0), integer(2, 1), data(3, text('Relay')), data(4, text('1.0')), data(5, text('0'))),
      avcMediaStreamNegotiatorMode: video ? 7 : 8, avcMediaStreamNegotiatorMediaBlob: await compress(blob), avcMediaStreamOptionCallID: callID});
  }
  async function mediaOffer(codec = 'HEVC', audioEnabled = false) {
    const random = length => crypto.getRandomValues(new Uint8Array(length));
    const uuid = random(16); uuid[6] = uuid[6] & 15 | 64; uuid[8] = uuid[8] & 63 | 128;
    const hex = [...uuid].map(byte => byte.toString(16).padStart(2, '0')).join('').toUpperCase();
    const callID = [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
    const source = new DataView(random(4).buffer).getUint32(0);
    const audioSource = new DataView(random(4).buffer).getUint32(0);
    const audioSend = random(46), audioReceive = random(46), videoSend = random(46), videoReceive = random(46);
    const [audio, video] = await Promise.all([offer(false, audioSource, callID, codec, audioEnabled), offer(true, source, callID, codec)]);
    const header = new Uint8Array(36), view = new DataView(header.buffer);
    header[0] = 0x1c; view.setUint16(2, audio.length + video.length + 216); view.setUint16(4, 3);
    // Do not claim 60 fps support merely because isConfigSupported succeeded.
    // In particular, a 4K 4:4:4 stream can require the installed CPU decoder.
    // This field is network byte order. Bits 0/1 advertise 60 fps tiers;
    // bit 2 suppresses the embedded cursor. Leave all three clear: Relay
    // requests the ordinary frame-rate policy and the cursor in the pixels.
    view.setUint32(6, 0);
    view.setUint16(10, audio.length); view.setUint16(12, video.length); header.set(uuid, 20);
    return {source, audioSource, audioSend, audioReceive, videoSend, videoReceive, bytes: join(header, audioSend, audioReceive, audio, videoSend, videoReceive, video)};
  }
  window.RelayApple.mediaOffer = mediaOffer;
})();
