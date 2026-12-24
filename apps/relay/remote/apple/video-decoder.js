// Shared WebCodecs lifecycle. Codec-specific parameter records and NAL types
// remain in hevc.js and h264.js; only installed OS decoders execute video code.
(() => {
  class MediaDecoder {
    constructor(config, output, error, recover, report, requestCatchUp) {
      Object.assign(this, {config, output, error, recover, report, requestCatchUp});
      this.parameters = new Map(); this.needsKeyframe = true;
      this.pending = new Map();
      this.submitted = 0;
      this.createDecoder();
    }
    createDecoder() {
      this.decoder = new VideoDecoder({output: frame => {
        const submittedAt = this.pending.get(frame.timestamp);
        this.pending.delete(frame.timestamp);
        const latency = submittedAt === undefined ? undefined : performance.now() - submittedAt;
        this.output(frame, latency);
      }, error: problem => {
        if (this.closed) return;
        this.error(problem);
      }});
    }
    updateParameters(units) {
      let changedParameters = false;
      for (const unit of units) {
        const type = this.unitType(unit);
        if (this.isParameter(unit)) {
          const previous = this.parameters.get(type);
          if (previous && (previous.length !== unit.length || previous.some((byte, index) => byte !== unit[index])))
            changedParameters = true;
          this.parameters.set(type, unit);
        }
      }
      if (changedParameters && this.decoder.state === 'configured') this.reset();
    }
    decode(units, timestamp, keyframe) {
      if (this.closed) return;
      this.updateParameters(units);
      if (!units.some(unit => this.isPicture(unit))) return;
      if (this.requestCatchUp && (!this.needsKeyframe || keyframe)) {
        const oldest = this.pending.values().next().value;
        const behind = this.decoder.decodeQueueSize >= 4 || this.pending.size >= 8 ||
          (this.pending.size >= 2 && performance.now() - oldest > 150);
        if (keyframe && behind) {
          // This picture can restart decoding independently. Discard queued
          // dependencies only now, while the last painted frame stays visible.
          this.reset();
        } else if (behind && !this.catchUpRequested) {
          this.catchUpRequested = true;
          this.requestCatchUp();
        } else if (!behind && this.pending.size <= 2) {
          this.catchUpRequested = false;
        }
      }
      const overloaded = this.requestCatchUp
        ? !keyframe && (this.pending.size >= 8 || this.decoder.decodeQueueSize >= 8)
        : this.decoder.decodeQueueSize > 16;
      // WebCodecs owns its submitted queue. Reduce new work before submission,
      // and only for pictures explicitly marked unused by later pictures.
      if (this.requestCatchUp && !this.needsKeyframe && !keyframe &&
          (this.pending.size >= 4 || this.decoder.decodeQueueSize >= 4) && this.canDiscard?.(units)) {
        this.skipNextDisposable = !this.skipNextDisposable;
        if (overloaded || this.skipNextDisposable) return;
      }
      if (overloaded) {
        // Preserve the decoder's reference pictures and let queued work drain.
        // Stop accepting dependent pictures until a requested keyframe arrives.
        // reset() here discarded the working state and could freeze the stream.
        // One dropped dependency starts one recovery episode. Further drops
        // while waiting for its keyframe cannot invalidate that episode again.
        if (!this.needsKeyframe) {
          this.needsKeyframe = true;
          const oldest = Math.min(...this.pending.values());
          this.report('Decoder backlog: ' + this.decoder.decodeQueueSize + ' queued requests; ' +
            (Number.isFinite(oldest) ? (performance.now() - oldest).toFixed(1) + ' ms oldest pending picture' : 'no pending picture timing'));
          this.recover('Decoder backlog reached its picture limit');
        }
        return;
      }
      if (this.needsKeyframe && !keyframe) return;
      if (this.decoder.state === 'unconfigured') {
        if (this.parameters.size !== this.parameterCount) return;
        const configuration = this.configurationRecord();
        this.decoder.configure({...this.config, ...configuration});
        this.report('Decoder configured: ' + configuration.codec + ', ' + configuration.codedWidth + ' × ' + configuration.codedHeight);
      }
      const pictures = this.pictureUnits(units);
      const data = this.serializePicture(pictures);
      const chunk = new EncodedVideoChunk({type: keyframe ? 'key' : 'delta', timestamp, data});
      // Timing metadata only; never retain a decoded picture or delay painting.
      if (this.pending.size >= 64) this.pending.delete(this.pending.keys().next().value);
      this.pending.set(timestamp, performance.now());
      this.decoder.decode(chunk);
      this.submitted++;
      this.needsKeyframe = false;
      return true;
    }
    pictureUnits(units) { return units.filter(unit => !this.isParameter(unit)); }
    serializePicture(pictures) {
      const length = pictures.reduce((total, unit) => total + 4 + unit.length, 0);
      if (length > 16 * 1024 * 1024) throw Error('Video picture exceeds limit');
      const data = new Uint8Array(length), view = new DataView(data.buffer);
      let offset = 0;
      for (const unit of pictures) {
        view.setUint32(offset, unit.length); data.set(unit, offset + 4);
        offset += 4 + unit.length;
      }
      return data;
    }
    reset() {
      if (this.closed) return;
      this.catchUpRequested = false;
      this.decoder.reset(); this.needsKeyframe = true;
      this.pending.clear();
    }
    close() {
      this.closed = true;
      this.pending.clear();
      if (this.decoder.state !== 'closed') this.decoder.close();
    }
  }
  window.RelayApple.MediaDecoder = MediaDecoder;
})();
