// Apple sends progressive I/P pictures in display order. Describe that order
// explicitly so installed decoders need not retain pictures for possible B frames.
(() => {
  const {Bits, Header, unescape, escape} = window.RelayApple.H264Syntax;
  function skipHrd(bits) {
    const count = bits.unsigned() + 1;
    if (count > 32) throw Error('Invalid H.264 HRD count');
    bits.read(8);
    for (let index = 0; index < count; index++) { bits.unsigned(); bits.unsigned(); bits.read(1); }
    bits.read(20);
  }
  class H264LowDelay {
    constructor() { this.sequences = new Map(); this.pictures = new Map(); this.previous = null; }
    sequence(unit) {
      const bytes = unescape(unit), bits = new Bits(bytes), header = new Header();
      const profile = bits.read(8); bits.read(16);
      const id = bits.unsigned();
      if (id > 31 || ![66, 77, 100].includes(profile)) throw Error('Unsupported low-delay H.264 profile');
      if (profile === 100 && (bits.unsigned() !== 1 || bits.unsigned() || bits.unsigned() || bits.read(1) || bits.read(1))) {
        throw Error('Unsupported low-delay H.264 chroma or scaling matrix');
      }
      const frameBits = bits.unsigned() + 4, orderType = bits.unsigned();
      const orderBits = orderType === 0 ? bits.unsigned() + 4 : 0;
      if (frameBits > 16 || orderBits > 16 || ![0, 2].includes(orderType)) throw Error('Unsupported H.264 picture order');
      const capacity = bits.unsigned();
      if (capacity > 16) throw Error('Too many H.264 reference pictures');
      bits.read(1); bits.unsigned(); bits.unsigned();
      if (!bits.read(1)) throw Error('Low-delay H.264 requires progressive pictures');
      bits.read(1);
      if (bits.read(1)) for (let index = 0; index < 4; index++) bits.unsigned();
      const vuiStart = bits.position;
      let boundaries = 1, limits = [0, 0, 16, 16], buffering = Math.max(1, capacity);
      if (bits.read(1)) {
        if (bits.read(1) && bits.read(8) === 255) bits.read(32);
        if (bits.read(1)) bits.read(1);
        if (bits.read(1)) { bits.read(4); if (bits.read(1)) bits.read(24); }
        if (bits.read(1)) { bits.unsigned(); bits.unsigned(); }
        if (bits.read(1)) { bits.read(32); bits.read(32); bits.read(1); }
        const nalHrd = bits.read(1); if (nalHrd) skipHrd(bits);
        const vclHrd = bits.read(1); if (vclHrd) skipHrd(bits);
        if (nalHrd || vclHrd) bits.read(1);
        bits.read(1); // pic_struct_present_flag
        header.copy(bytes, 0, bits.position);
        if (bits.read(1)) {
          boundaries = bits.read(1);
          limits = [bits.unsigned(), bits.unsigned(), bits.unsigned(), bits.unsigned()];
          bits.unsigned(); buffering = Math.max(buffering, bits.unsigned());
          if (buffering > 16) throw Error('Unsupported H.264 picture buffer');
        }
      } else {
        header.copy(bytes, 0, vuiStart); header.write(1);
        header.write(0, 8); // Absent optional VUI fields, through pic_struct_present_flag.
      }
      if (bits.read(1) !== 1) throw Error('Invalid H.264 SPS trailing bits');
      while (bits.position % 8) if (bits.read(1)) throw Error('Invalid H.264 SPS padding');
      if (bits.position !== bytes.length * 8) throw Error('Unexpected H.264 SPS extension');
      header.write(1); header.write(boundaries);
      for (const limit of limits) header.unsigned(limit);
      header.unsigned(0); // max_num_reorder_frames: decode order is display order.
      header.unsigned(buffering); // Retain the original reference-picture capacity.
      header.write(1); // rbsp_stop_one_bit, followed by zero padding.
      this.sequences.set(id, {frameBits, orderBits, orderType});
      return escape(unit[0], header.bytes(0));
    }
    validatePicture(units) {
      for (const unit of units) {
        const type = unit[0] & 31;
        if (type === 7) this.sequence(unit);
        else if (type === 8) {
          const bits = new Bits(unescape(unit)), id = bits.unsigned(), sequence = bits.unsigned();
          if (id > 255 || sequence > 31) throw Error('Invalid H.264 picture parameters');
          bits.read(1);
          this.pictures.set(id, {sequence, bottomOrder: bits.read(1)});
        }
      }
      const pictures = units.filter(unit => (unit[0] & 31) >= 1 && (unit[0] & 31) <= 5);
      if (pictures.length !== 1) throw Error('Low-delay H.264 requires one slice per picture');
      const unit = pictures[0], bits = new Bits(unescape(unit));
      if (bits.unsigned()) throw Error('Unsupported partial H.264 picture');
      const type = bits.unsigned(), picture = this.pictures.get(bits.unsigned());
      const sequence = this.sequences.get(picture?.sequence);
      if (type > 9 || ![0, 2].includes(type % 5) || !sequence) throw Error('Low-delay H.264 requires I/P pictures');
      const frame = bits.read(sequence.frameBits), idr = (unit[0] & 31) === 5;
      if (idr) bits.unsigned();
      const order = sequence.orderType === 0 ? bits.read(sequence.orderBits) : frame * 2 - (unit[0] & 96 ? 0 : 1);
      if (sequence.orderType === 0 && picture.bottomOrder && bits.signed()) throw Error('Unsupported H.264 field order');
      const maximum = 2 ** (sequence.orderType === 0 ? sequence.orderBits : sequence.frameBits + 1);
      if (!idr && this.previous) {
        const difference = (order - this.previous.order + maximum) % maximum;
        if (this.previous.sequence !== picture.sequence || !difference || difference >= maximum / 2) {
          throw Error('H.264 pictures are not in display order');
        }
      }
      this.previous = {sequence: picture.sequence, order};
    }
  }
  window.RelayApple.H264LowDelay = H264LowDelay;
})();
