// H.264 4:2:0 is supported by many installed GPU decoders that cannot decode
// Apple's HEVC 4:4:4 stream. The server's SPS, not the offer, identifies it.
(() => {
  class H264Decoder extends window.RelayApple.MediaDecoder {
    constructor(config, ...callbacks) {
      super(config, ...callbacks);
      // Apply the selected Linux decoder compatibility policy.
      // Keep the native macOS/Windows hardware paths byte-for-byte unchanged.
      this.references = config.implementation === 'openh264' ? new window.RelayApple.H264References() : null;
      this.lowDelay = config.implementation === 'ffmpeg' ? new window.RelayApple.H264LowDelay() : null;
    }
    pictureUnits(units) {
      this.lowDelay?.validatePicture(units);
      return this.references ? this.references.rewrite(units) : super.pictureUnits(units);
    }
    static async configuration(preference = {}) {
      if (typeof VideoDecoder !== 'function') return null;
      const hardwareAcceleration = preference.hardwareAcceleration || 'prefer-hardware';
      const config = {codec: 'avc1.640033', codedWidth: 3840, codedHeight: 2160,
        hardwareAcceleration, optimizeForLatency: true};
      try {
        const result = await VideoDecoder.isConfigSupported(config);
        return result.supported ? {...result.config, implementation: preference.implementation} : null;
      } catch (_) { return null; }
    }
    get parameterCount() { return 2; }
    unitType(unit) { return unit[0] & 31; }
    isParameter(unit) { const type = this.unitType(unit); return type === 7 || type === 8; }
    isPicture(unit) { const type = this.unitType(unit); return type >= 1 && type <= 5; }
    canDiscard(units) { return units.every(unit => unit[0] === 1); } // Non-reference slice only.
    isKeyframe(units) { return units.some(unit => this.unitType(unit) === 5); }
    configurationRecord() {
      const original = this.parameters.get(7), pps = this.parameters.get(8);
      const sps = original && this.lowDelay ? this.lowDelay.sequence(original) : original;
      if (!sps || sps.length < 4 || !pps || sps.length > 65535 || pps.length > 65535) {
        throw Error('Invalid H.264 parameter sets');
      }
      const {join, number} = window.RelayApple;
      const codec = 'avc1.' + [...sps.subarray(1, 4)].map(value => value.toString(16).padStart(2, '0')).join('');
      const description = join(new Uint8Array([1, sps[1], sps[2], sps[3], 255, 225]),
        number(sps.length, 2), sps, number(1, 1), number(pps.length, 2), pps);
      return {codec, codedWidth: this.config.codedWidth, codedHeight: this.config.codedHeight, description};
    }
  }
  window.RelayApple.H264Decoder = H264Decoder;
})();
