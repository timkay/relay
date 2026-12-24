// Sample the canvas already painted by the decoder. Only this tile-sized
// canvas is extra; no second framebuffer or additional remote connection.
(() => {
  window.startRelayPreview = (remote, publish, regions) => {
    const thumbnail = document.createElement('canvas');
    thumbnail.width = 192; thumbnail.height = 108;
    const context = thumbnail.getContext('2d', {alpha: false});
    let frames = 0, reportedError = false;
    const previous = new Map();
    const timer = setInterval(() => {
      if (!remote.frames || remote.frames === frames || !remote.canvas.width || !remote.canvas.height) return;
      if (!remote.paintedPixels && !remote.videoActive) return;
      try {
        const source = remote.presentationSource || remote.canvas;
        if (source.tagName === 'VIDEO' && source.readyState < 2) return;
        const sourceWidth = source.videoWidth || source.width, sourceHeight = source.videoHeight || source.height;
        const screens = regions?.() || [{x: 0, y: 0, width: sourceWidth, height: sourceHeight}];
        const detailed = globalThis.RelayDiagnostics?.enabled === true;
        const started = detailed ? performance.now() : 0, startedAt = detailed ? Date.now() : 0;
        let drawMs = 0, jpegMs = 0, publishMs = 0, published = 0;
        for (const screen of screens) {
          const scale = Math.min(thumbnail.width / screen.width, thumbnail.height / screen.height);
          const width = screen.width * scale, height = screen.height * scale;
          const drawStarted = detailed ? performance.now() : 0;
          context.fillStyle = '#10202a';
          context.fillRect(0, 0, thumbnail.width, thumbnail.height);
          context.drawImage(source, screen.x, screen.y, screen.width, screen.height,
            (thumbnail.width - width) / 2, (thumbnail.height - height) / 2, width, height);
          const drawn = detailed ? performance.now() : 0;
          const image = thumbnail.toDataURL('image/jpeg', 0.55);
          const encoded = detailed ? performance.now() : 0;
          drawMs += drawn - drawStarted;
          jpegMs += encoded - drawn;
          // Leave room for JSON and the computer ID in the 20 KB host bridge.
          if (!image.startsWith('data:image/jpeg;base64,') || image.length > 16000 || image === previous.get(screen.id)) continue;
          publish(image, screen.id);
          if (detailed) publishMs += performance.now() - encoded;
          published++;
          previous.set(screen.id, image);
        }
        frames = remote.frames;
        // Readback may finish during JPEG encoding, so report both stages.
        if (detailed) remote.log?.({event: 'tile-preview-timing', reason: JSON.stringify({startedAt,
          source: source.tagName, sourceWidth, sourceHeight, screens: screens.length, published,
          drawMs, jpegMs, publishMs, totalMs: performance.now() - started})});
      } catch (error) {
        // A preview failure must not interrupt desktop rendering or input.
        if (!reportedError) console.warn('Relay tile preview: ' + error.message);
        reportedError = true;
      }
    }, 10000);
    return {close() { clearInterval(timer); }};
  };
})();
