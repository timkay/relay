// Use the WebView's installed codec stack. Never download or bundle a decoder.
(() => {
  class HevcDecoder extends window.RelayApple.MediaDecoder {
    static async configuration() {
      if (typeof VideoDecoder !== 'function') return null;
      // Apple Screen Sharing uses Main 4:4:4 in the Range Extensions family.
      // BE.08 identifies 8-bit 4:4:4; B0 alone leaves the subprofile undefined.
      // Hardware preference does not prove hardware acceleration was granted.
      for (const hardwareAcceleration of ['prefer-hardware', 'no-preference']) {
        const config = {codec: 'hev1.4.10.L153.BE.08', codedWidth: 3840, codedHeight: 2160,
          hardwareAcceleration, optimizeForLatency: true};
        try {
          const result = await VideoDecoder.isConfigSupported(config);
          if (result.supported) return result.config;
        } catch (_) { /* An unsupported OS codec leaves the framebuffer active. */ }
      }
      return null;
    }
    get parameterCount() { return 3; }
    unitType(unit) { return unit[0] >> 1 & 63; }
    isParameter(unit) { const type = this.unitType(unit); return type >= 32 && type <= 34; }
    isPicture(unit) { return this.unitType(unit) <= 31; }
    canDiscard(units) {
      // TRAIL_N, TSA_N, STSA_N, RADL_N and RASL_N are non-reference pictures.
      return units.every(unit => unit.length >= 2 && this.unitType(unit) <= 8 && !(this.unitType(unit) & 1) &&
        !(unit[0] & 1) && !(unit[1] & 0xf8)); // Base layer only.
    }
    isKeyframe(units) { return units.some(unit => { const type = this.unitType(unit); return type >= 16 && type <= 23; }); }
    configurationRecord() {
      const sps = this.parameters.get(33), rbsp = [];
      for (let index = 2; index < sps.length; index++) {
        if (index >= 4 && sps[index] === 3 && sps[index - 1] === 0 && sps[index - 2] === 0) continue;
        rbsp.push(sps[index]);
      }
      if (rbsp.length < 13) throw Error('Truncated HEVC sequence parameters');
      let position = 13 * 8;
      const bits = count => {
        if (position + count > rbsp.length * 8) throw Error('Truncated HEVC SPS');
        let value = 0;
        for (let index = 0; index < count; index++, position++) value = value * 2 + (rbsp[position >> 3] >> (7 - (position & 7)) & 1);
        return value;
      };
      const unsigned = () => {
        let zeros = 0;
        while (!bits(1)) if (++zeros > 30) throw Error('Invalid HEVC SPS integer');
        return 2 ** zeros - 1 + bits(zeros);
      };
      const layers = rbsp[0] >> 1 & 7, profiles = [], levels = [];
      for (let layer = 0; layer < layers; layer++) { profiles.push(bits(1)); levels.push(bits(1)); }
      if (layers) bits((8 - layers) * 2);
      for (let layer = 0; layer < layers; layer++) {
        if (profiles[layer]) { bits(32); bits(32); bits(24); }
        if (levels[layer]) bits(8);
      }
      unsigned();
      const chroma = unsigned();
      if (chroma > 3) throw Error('Invalid HEVC chroma format');
      if (chroma === 3) bits(1);
      const codedWidth = unsigned(), codedHeight = unsigned();
      if (!codedWidth || !codedHeight || codedWidth * codedHeight > 16777216) throw Error('Unsupported HEVC picture size');
      if (bits(1)) { unsigned(); unsigned(); unsigned(); unsigned(); }
      const lumaDepth = unsigned(), chromaDepth = unsigned();
      if (lumaDepth > 8 || chromaDepth > 8) throw Error('Unsupported HEVC bit depth');
      // The general profile/tier/level follows the first SPS byte. Preserve
      // the server's constraints instead of assuming every HEVC stream is Main.
      const description = new Uint8Array(23), view = new DataView(description.buffer);
      description[0] = 1; description.set(rbsp.slice(1, 13), 1);
      view.setUint16(13, 0xf000); description[15] = 0xfc;
      description[16] = 0xfc | chroma;
      description[17] = 0xf8 | lumaDepth; description[18] = 0xf8 | chromaDepth;
      description[21] = (((rbsp[0] >> 1 & 7) + 1) << 3) | ((rbsp[0] & 1) << 2) | 3;
      description[22] = 3;
      const {join, number} = window.RelayApple;
      const arrays = [...this.parameters].map(([type, unit]) => {
        if (unit.length > 65535) throw Error('Oversized HEVC parameter set');
        return join(number(128 | type, 1), number(1, 2), number(unit.length, 2), unit);
      });
      let compatibility = 0;
      for (let bit = 0; bit < 32; bit++) compatibility = (compatibility * 2 + ((rbsp[5 - (bit >> 3)] >> (bit & 7)) & 1)) >>> 0;
      const constraints = rbsp.slice(6, 12);
      while (constraints.length && !constraints[constraints.length - 1]) constraints.pop();
      const profile = ['', 'A', 'B', 'C'][rbsp[1] >> 6] + (rbsp[1] & 31);
      const codec = ['hvc1', profile, compatibility.toString(16), (rbsp[1] & 32 ? 'H' : 'L') + rbsp[12],
        ...constraints.map(value => value.toString(16).padStart(2, '0'))].join('.');
      return {codec, codedWidth, codedHeight, description: join(description, ...arrays)};
    }
  }
  window.RelayApple.HevcDecoder = HevcDecoder;
})();
