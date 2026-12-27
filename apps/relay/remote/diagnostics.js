// One policy shared by the native host and each browser page. Connection,
// error and recovery records remain available with detailed logging disabled.
(() => {
  const detailedEvents = new Set([
    'rate', 'receiving', 'framebuffer-pixel-sample', 'viewer-geometry',
    'command-key-input', 'command-shortcut-input', 'alt-shortcut-input', 'native-right-button',
    'right-button-input', 'pointer-button-input', 'pointer-edge-input', 'wheel-input', 'apple-video-packets',
  ]);
  globalThis.RelayDiagnostics = {
    enabled: false,
    shouldLog(event) {
      return this.enabled || !(detailedEvents.has(event) ||
        event?.endsWith('-timing') || event?.endsWith('-progress'));
    },
  };
})();
