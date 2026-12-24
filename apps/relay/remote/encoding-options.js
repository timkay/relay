// Stable saved choices identify both the wire encoding and its local decoder.
// Availability is checked again in the receiving WebView before negotiation.
export function encodingOptions(platform, h264) {
  const system = platform === 'macos' ? 'macOS / WebKit' : platform === 'windows' ? 'Windows / WebView2' : 'WebKitGTK / GStreamer';
  const video = h264 || [
    {id: 'H.264:hardware', encoding: 'H.264', hardwareAcceleration: 'prefer-hardware',
      description: system + ', hardware preferred; the WebView chooses the installed decoder'},
    {id: 'H.264:software', encoding: 'H.264', hardwareAcceleration: 'prefer-software',
      description: system + ', software preferred; the WebView chooses the installed decoder'},
  ];
  return {
    apple: [...video,
      {id: 'Zlib', encoding: 'Zlib', description: 'Lossless Apple rectangles; the WebView’s built-in DecompressionStream'},
      {id: 'HEVC', encoding: 'HEVC', description: system + ', installed HEVC 4:4:4 decoder'},
    ],
    vnc: [
      {id: 'ZRLE', encoding: 'ZRLE', description: 'Relay ZRLE tiles; the WebView’s built-in DecompressionStream'},
      {id: 'Hextile', encoding: 'Hextile', description: 'Relay’s JavaScript Hextile decoder'},
      {id: 'Raw', encoding: 'Raw', description: 'Uncompressed pixels; Relay’s JavaScript pixel conversion'},
    ],
  };
}

export function validEncoding(mode, value) {
  if (mode === 'rdp') return ['Auto','FreeRDP','JavaScript','FreeRDPGtk','JavaScriptQt','JavaScriptFFmpeg','JavaScriptQtBitmap'].includes(value);
  if (mode === 'vnc') return ['Auto', 'ZRLE', 'Hextile', 'Raw'].includes(value);
  return ['Auto', 'H.264', 'Zlib', 'HEVC', 'H.264:hardware', 'H.264:software', 'H.264:qt'].includes(value) ||
    typeof value === 'string' && /^H\.264:gst-[a-zA-Z0-9_-]{1,80}$/.test(value);
}

// Auto chooses the first available implementation. An explicit choice never
// substitutes another decoder after failure; reconnects make the same selection.
export function selectEncoding(options, preference = 'Auto') {
  if (preference === 'Auto') return options.find(option => option.available !== false);
  const selected = options.find(option => option.id === preference) ||
    options.find(option => option.encoding === preference);
  return selected?.available !== false ? selected : undefined;
}
