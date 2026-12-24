// Offline diagnostic page. Use the same depacketizer and decoder as live Relay.
(() => {
  const canvas = document.getElementById('desktop'), context = canvas.getContext('2d');
  const status = document.getElementById('status');
  const host = (action, values = {}) => {
    const text = JSON.stringify({action, ...values});
    if (window.webkit?.messageHandlers?.windowAction) window.webkit.messageHandlers.windowAction.postMessage(text);
    else window.chrome?.webview.postMessage(text);
  };
  const log = detail => { status.textContent += '\n' + detail; host('replay-log', {detail}); };
  async function replay(h264Preference) {
    const capture = JSON.parse(document.getElementById('capture').textContent);
    const Apple = window.RelayApple;
    const Decoder = capture.codec === 'H.264' ? Apple.H264Decoder : Apple.HevcDecoder;
    const Packets = capture.codec === 'H.264' ? Apple.H264Packets : Apple.VideoPackets;
    const config = await Decoder.configuration(h264Preference);
    if (!config) throw Error('The installed WebView has no compatible ' + (capture.codec || 'HEVC') + ' decoder');
    let frames = 0, base;
    const timing = {count: 0, total: 0, maximum: 0};
    const decoder = new Decoder(config, (frame, latency) => {
      if (latency !== undefined) {
        timing.count++; timing.total += latency;
        timing.maximum = Math.max(timing.maximum, latency);
      }
      try {
        if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) {
          canvas.width = frame.displayWidth; canvas.height = frame.displayHeight;
        }
        context.drawImage(frame, 0, 0); frames++;
        if (frames === 1) log('First decoded frame: ' + frame.displayWidth + ' × ' + frame.displayHeight);
      } finally { frame.close(); }
    }, error => log('Decode failed: ' + error.message), () => log('Decoder requested a new keyframe'), log);
    if (decoder.references) log('Apple reference translation enabled');
    const packets = new Packets(({timestamp, units}) => {
      const key = decoder.isKeyframe(units);
      base ??= timestamp;
      decoder.decode(units, Math.round(((timestamp - base) >>> 0) * 1000000 / 90000), key);
    }, () => { decoder.needsKeyframe = true; log('Packet recovery requested'); }, log);
    const start = performance.now();
    for (const item of capture.packets) {
      const delay = item.elapsed - (performance.now() - start);
      if (delay > 1) await new Promise(resolve => setTimeout(resolve, delay));
      packets.receive({...item, payload: Uint8Array.from(atob(item.payload), character => character.charCodeAt(0))});
    }
    await new Promise(resolve => setTimeout(resolve, 500));
    log('Before flush: ' + frames + ' frames, pending ' + decoder.pending.size);
    if (timing.count) log('Decoder timing: ' + timing.count + ' frames, average ' +
      (timing.total / timing.count).toFixed(1) + ' ms, maximum ' + timing.maximum.toFixed(1) + ' ms');
    if (decoder.decoder.state === 'configured') {
      try { await decoder.decoder.flush(); } catch (error) { log('Flush: ' + error.message); }
    }
    log(capture.packets.length + ' packets, ' + packets.pictures + ' pictures, ' + frames + ' decoded frames');
    if (capture.snapshot && frames) {
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      host('replay-snapshot', {bytes: [...new Uint8Array(await blob.arrayBuffer())]});
    }
    packets.close(); decoder.close(); host('replay-finished');
  }
  window.startReplay = preference => replay(preference).catch(error => { log(error.stack || error.message); host('replay-finished'); });
  host('replay-ready');
})();
