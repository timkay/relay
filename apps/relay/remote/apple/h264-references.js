// OpenH264 2.6's CABAC reference-list path looks up LongTermPicNum, but
// MMCO 6 records only LongTermFrameIdx. Apple's numbered long-term references
// consequently select an older picture. Represent the same retained pictures
// as short-term references and rewrite only the slice-header instructions.
// CABAC picture data, quantization, dimensions and picture order stay intact.
(() => {
  const {Bits, Header, unescape, escape} = window.RelayApple.H264Syntax;
  class H264References {
    constructor() { this.sequences = new Map(); this.pictures = new Map(); this.references = []; }
    parameters(unit) {
      const type = unit[0] & 31, bits = new Bits(unescape(unit));
      if (type === 7) {
        const profile = bits.read(8); bits.read(16);
        const id = bits.unsigned();
        if (id > 31) throw Error('Invalid H.264 sequence id');
        if (profile === 100) {
          if (bits.unsigned() !== 1 || bits.unsigned() !== 0 || bits.unsigned() !== 0 || bits.read(1) || bits.read(1)) {
            throw Error('Unsupported H.264 reference profile');
          }
        } else if (profile !== 77) throw Error('Unsupported H.264 reference profile');
        const frameBits = bits.unsigned() + 4, orderType = bits.unsigned();
        const orderBits = orderType === 0 ? bits.unsigned() + 4 : 0;
        const capacity = bits.unsigned();
        if (frameBits > 16 || orderBits > 16 || ![0, 2].includes(orderType) || !capacity || capacity > 16) {
          throw Error('Unsupported H.264 reference geometry');
        }
        bits.read(1); bits.unsigned(); bits.unsigned();
        if (!bits.read(1)) throw Error('Interlaced H.264 reference conversion is unsupported');
        this.sequences.set(id, {frameBits, orderBits, capacity});
      } else if (type === 8) {
        const id = bits.unsigned(), sequence = bits.unsigned();
        if (id > 255 || sequence > 31 || !bits.read(1)) throw Error('Unsupported H.264 picture parameters');
        const bottomOrder = bits.read(1);
        if (bits.unsigned()) throw Error('H.264 slice groups are unsupported');
        const active = bits.unsigned() + 1; bits.unsigned();
        if (active > 16 || bits.read(1) || bits.read(2)) throw Error('H.264 weighted references are unsupported');
        bits.signed(); bits.signed(); bits.signed();
        const deblocking = bits.read(1); bits.read(1);
        const redundant = bits.read(1);
        this.pictures.set(id, {sequence, bottomOrder, active, deblocking, redundant});
      }
    }
    rewrite(units) {
      for (const unit of units) if ([7, 8].includes(unit[0] & 31)) this.parameters(unit);
      const pictures = units.filter(unit => (unit[0] & 31) >= 1 && (unit[0] & 31) <= 5);
      // Relay requests one full-screen picture. Reject unsupported syntax rather
      // than guessing reference identities and silently corrupting later frames.
      if (pictures.length !== 1) throw Error('H.264 reference conversion requires one slice per picture');
      const rewritten = this.slice(pictures[0]);
      return units.filter(unit => ![7, 8].includes(unit[0] & 31)).map(unit => unit === pictures[0] ? rewritten : unit);
    }
    slice(unit) {
      const idr = (unit[0] & 31) === 5, reference = !!(unit[0] & 96);
      const bytes = unescape(unit), bits = new Bits(bytes), header = new Header();
      if (bits.unsigned() !== 0) throw Error('Unsupported H.264 partial picture');
      const sliceType = bits.unsigned(), type = sliceType % 5, picture = this.pictures.get(bits.unsigned());
      const sequence = this.sequences.get(picture?.sequence);
      if (sliceType > 9 || ![0, 2].includes(type) || !picture || !sequence) throw Error('Unsupported H.264 reference slice');
      const frame = bits.read(sequence.frameBits), maximum = 2 ** sequence.frameBits;
      if (idr) bits.unsigned();
      if (sequence.orderBits) { bits.read(sequence.orderBits); if (picture.bottomOrder) bits.signed(); }
      if (picture.redundant) bits.unsigned();
      const previous = idr ? [] : this.references;
      if (reference && previous.some(item => item.frame === frame)) {
        throw Error('H.264 reference outlived its frame-number range');
      }
      const distance = number => (frame - number + maximum) % maximum || maximum;
      let start = 0;
      if (type === 0) {
        const active = bits.read(1) ? bits.unsigned() + 1 : picture.active;
        if (active > 16) throw Error('Too many H.264 active references');
        let list = [...previous.filter(item => item.long === null).sort((a, b) => distance(a.frame) - distance(b.frame)),
          ...previous.filter(item => item.long !== null).sort((a, b) => a.long - b.long)];
        const modificationStart = bits.position;
        if (bits.read(1)) {
          let predicted = frame, index = 0;
          for (;;) {
            const operation = bits.unsigned();
            if (operation === 3) break;
            if (operation > 2 || index >= active) throw Error('Invalid H.264 reference selection');
            const number = bits.unsigned();
            let selected;
            if (operation === 2) selected = previous.find(item => item.long === number);
            else {
              predicted = (predicted + (operation === 0 ? -1 : 1) * (number + 1) + maximum) % maximum;
              selected = previous.find(item => item.long === null && item.frame === predicted);
            }
            if (!selected) throw Error('H.264 picture refers to a missing frame');
            list = [...list.slice(0, index), selected, ...list.slice(index).filter(item => item !== selected)];
            index++;
          }
        }
        if (list.length < active) throw Error('Missing H.264 active reference');
        header.copy(bytes, 0, modificationStart); header.write(1);
        let predicted = frame;
        for (const selected of list.slice(0, active)) {
          const difference = (predicted - selected.frame + maximum) % maximum || maximum;
          header.unsigned(0); header.unsigned(difference - 1); predicted = selected.frame;
        }
        header.unsigned(3); start = bits.position;
      }
      let next = previous.map(item => ({...item})), currentLong = null, storedFrame = frame;
      if (reference) {
        header.copy(bytes, start, bits.position);
        if (idr) {
          header.write(bits.read(1)); currentLong = bits.read(1) ? 0 : null;
          header.write(0);
        } else {
          // Explicitly release the same pictures the original stream releases.
          // Sliding-window eviction would otherwise remove an original long-term
          // picture now represented as short-term in the installed decoder.
          header.write(1);
          const remove = selected => {
            if (!selected) throw Error('H.264 releases a missing reference');
            header.unsigned(1); header.unsigned(distance(selected.frame) - 1);
            next = next.filter(item => item !== selected);
          };
          if (bits.read(1)) {
            for (let count = 0;; count++) {
              const operation = bits.unsigned();
              if (!operation) break;
              if (count >= 32 || operation > 6) throw Error('Invalid H.264 reference marking');
              if (operation === 1 || operation === 3) {
                const number = (frame - bits.unsigned() - 1 + maximum) % maximum;
                const selected = next.find(item => item.long === null && item.frame === number);
                if (operation === 1) remove(selected);
                else {
                  const index = bits.unsigned(), replaced = next.find(item => item.long === index);
                  if (replaced) remove(replaced);
                  if (!selected) throw Error('H.264 marks a missing reference');
                  selected.long = index;
                }
              } else if (operation === 2) {
                const index = bits.unsigned(); remove(next.find(item => item.long === index));
              } else if (operation === 4) {
                const limit = bits.unsigned();
                for (const selected of [...next]) if (selected.long !== null && selected.long >= limit) remove(selected);
              } else if (operation === 5) {
                header.unsigned(5); next = []; storedFrame = 0;
              } else {
                currentLong = bits.unsigned();
                const replaced = next.find(item => item.long === currentLong);
                if (replaced) remove(replaced);
              }
            }
          } else if (next.length >= sequence.capacity) {
            remove(next.filter(item => item.long === null).sort((a, b) => distance(b.frame) - distance(a.frame))[0]);
          }
          header.unsigned(0);
        }
        start = bits.position;
        if (next.length >= sequence.capacity) throw Error('H.264 reference capacity exceeded');
        next.push({frame: storedFrame, long: currentLong});
      }
      if (type === 0) bits.unsigned(); // cabac_init_idc
      bits.signed(); // slice_qp_delta
      if (picture.deblocking && bits.unsigned() !== 1) { bits.signed(); bits.signed(); }
      header.copy(bytes, start, bits.position);
      while (bits.position % 8) if (bits.read(1) !== 1) throw Error('Invalid H.264 CABAC alignment');
      const rewritten = escape(unit[0], window.RelayApple.join(header.bytes(), bytes.subarray(bits.position / 8)));
      this.references = next;
      return rewritten;
    }
  }
  window.RelayApple.H264References = H264References;
})();
