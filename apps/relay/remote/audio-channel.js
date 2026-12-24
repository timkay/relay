import { encodeText } from '../../../js/nicotine/encode-text.js';
import { Decoder } from '../../../js/nicotine/media/aac/adapter.js';
import './apple/audio-timing.js';

// This private channel has no network destination. It receives only already
// authenticated AAC access units from the viewer and returns bounded PCM blocks.
export function audioChannel(bridge, log) {
  let decoder, timing;
  const message = value => channel.send(new Uint8Array(encodeText(JSON.stringify(value))));
  const channel = bridge.localChannel(Symbol('audio'), bytes => {
    if (!decoder || !bytes.length || bytes.length > 4096) return;
    try {
      timing.gap('aacInputGap'); timing.count('aacInputs');
      const detailed = timing.enabled;
      const started = detailed ? performance.now() : 0, output = decoder.decode(bytes);
      if (detailed) timing.observe('decodeDuration', performance.now() - started);
      if (!output) { timing.count('noOutput'); return; }
      const packet = new Uint8Array(12 + output.pcm.byteLength), view = new DataView(packet.buffer);
      packet[0] = 1; view.setUint32(4, output.sampleRate, true); view.setUint32(8, output.channels, true);
      packet.set(new Uint8Array(output.pcm.buffer, output.pcm.byteOffset, output.pcm.byteLength), 12);
      timing.count('pcmBlocks');
      if (!channel.send(packet)) timing.count('pcmSendDrops');
      const summary = timing.take();
      if (summary) message({decoderTiming: summary});
    } catch (error) { decoder.close(); decoder = null; message({error: error.message}); }
  }, () => {
    try { timing = new globalThis.RelayAudioTiming(); decoder = new Decoder(); message({ready: true}); }
    catch (error) { message({error: error.message}); }
  }, () => { decoder?.close(); decoder = null; }, {priority: true,
    event: event => log?.({...event, event: 'apple-audio-decoder-' + event.event})});
  return channel;
}

// RDPSND already supplies signed 16-bit PCM. Keep it off the graphics queue,
// and never pass remote audio through the AAC decoder.
export function rdpAudioChannel(bridge) {
  const message = value => channel.send(new Uint8Array(encodeText(JSON.stringify(value))));
  const channel = bridge.localChannel(Symbol('rdp audio'), () => {
    throw Error('RDP playback does not accept audio input');
  }, () => message({ready:true}), undefined, {priority:true});
  return {
    url:channel.url,
    close:channel.close,
    fail:reason => message({error:reason}),
    play({samples,rate,channels}) {
      if (!channel.writable()) return;
      const packet = new Uint8Array(12 + samples.length);
      const header = new DataView(packet.buffer);
      packet[0] = 2;
      header.setUint32(4,rate,true);
      header.setUint32(8,channels,true);
      packet.set(samples,12);
      channel.send(packet);
    },
  };
}
