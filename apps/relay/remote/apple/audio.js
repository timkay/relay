// Web Audio playback for decoded Apple audio and native RDP PCM.
// Each viewer uses a private, flow-controlled channel.
(() => {
  class AudioPlayback {
    constructor(rfb) {
      this.protocol = rfb.rdpBitmap ? 'rdp' : 'apple';
      this.rfb = rfb;
      this.nextTime = 0; this.sources = new Set(); this.received = 0;
      this.packets = new globalThis.RelayAudioQueue();
      this.timing = new globalThis.RelayAudioTiming();
      this.resetBuffer();
      // A WebView may leave the initial resume pending until a user gesture.
      // Retry inside ordinary input without consuming it or waking a quiet device.
      this.resumeOnInput = () => {
        if (!this.idle && this.context.state !== 'running') this.resume();
      };
    }
    resetBuffer() {
      this.buffering = new globalThis.RelayAudioBuffer(this.rfb.rdpBitmap ? 2 : 0);
    }
    resume() {
      this.context.resume().catch(() => this.updateBufferOverlay(true));
    }
    watchInput(enabled) {
      for (const event of ['pointerdown', 'pointerup', 'keydown', 'focus', 'pageshow']) {
        if (enabled) window.addEventListener(event, this.resumeOnInput, true);
        else window.removeEventListener(event, this.resumeOnInput, true);
      }
    }
    outputStateChanged() {
      this.watchInput(!this.idle && this.context.state !== 'running');
      this.updateBufferOverlay(true);
    }
    closeOutput() {
      this.watchInput(false);
      if (!this.context) return;
      this.context.onstatechange = null;
      this.context.close().catch(() => {});
    }
    updateBufferOverlay(force = false) {
      if ((!this.rfb.showAudioBuffer && !this.error) || this.closed) {
        this.bufferOverlay?.remove(); this.bufferOverlay = null;
        return;
      }
      const now = performance.now();
      if (!force && this.bufferOverlay && now - this.bufferOverlayUpdated < 250) return;
      this.bufferOverlayUpdated = now;
      if (!this.bufferOverlay) {
        this.bufferOverlay = document.createElement('div');
        this.bufferOverlay.className = 'relay-audio-buffer-overlay';
        this.bufferOverlay.setAttribute('aria-label', 'Audio buffer size');
        this.bufferOverlay.title = 'Queued audio, target and recent signal before device output';
        Object.assign(this.bufferOverlay.style, {position:'fixed', left:'12px', bottom:'12px',
          zIndex:'7', pointerEvents:'none', padding:'7px 10px', borderRadius:'6px',
          background:'#111c', color:'#fff', font:'13px/1.5 monospace'});
        globalThis.RelayOverlayStack.add(this.bufferOverlay, 3);
      }
      const queued = Math.round(Math.max(0, this.nextTime - (this.context?.currentTime || 0)) * 1000);
      // Keep diagnostics over the remote picture when it occupies only part
      // of the native window. Source crops supply their own visible bounds.
      globalThis.RelayOverlayStack.position(this.rfb.overlayBounds);
      this.bufferOverlay.style.whiteSpace = 'nowrap';
      // Report the signal in recently scheduled samples, before device volume.
      const signal = Date.now() - this.rfb.lastAudibleAt < 500 ? 'signal' : 'silent';
      this.bufferOverlay.textContent = this.error ? 'Audio unavailable'
        : this.context?.state !== 'running' && !this.idle ? 'Audio paused'
        : `Audio buffer: ${queued} ms · target: ${Math.round(this.buffering.target * 1000)} ms · ${signal}`;
    }
    async start() {
      const Context = window.AudioContext || window.webkitAudioContext;
      if (!Context) throw Error('This WebView has no audio output.');
      this.context = new Context({latencyHint: 'interactive'});
      this.output = this.context.destination;
      this.context.onstatechange = () => this.outputStateChanged();
      this.outputStateChanged();
      this.resume();
      this.socket = new WebSocket(this.rfb.audioURL); this.socket.binaryType = 'arraybuffer';
      this.acknowledgements = new window.RelayApple.Acknowledgements(this.socket);
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error('Audio decoder timed out.')), 5000);
        this.socket.onmessage = event => {
          if (this.closed || !(event.data instanceof ArrayBuffer)) return;
          const bytes = new Uint8Array(event.data); this.received += bytes.length;
          this.acknowledgements.update(this.received);
          try {
            if (bytes[0] === (this.rfb.rdpBitmap ? 2 : 1)) {
              if (this.rfb.rdpBitmap) {
                this.wake();
                this.inputPackets = (this.inputPackets || 0) + 1;
              }
              this.timing.gap('pcmArrivalGap');
              this.play(bytes);
              return;
            }
            const value = JSON.parse(new TextDecoder().decode(bytes));
            if (value.error) { clearTimeout(timer); this.fail(value.error); reject(Error(value.error)); }
            else if (value.ready) {
              clearTimeout(timer);
              this.ready = true; resolve();
            } else if (value.decoderTiming) {
              this.rfb.log?.({event: 'apple-audio-decoder-timing', reason: JSON.stringify(value.decoderTiming)});
            }
          } catch (error) { clearTimeout(timer); this.fail(error.message); reject(error); }
        };
        const failed = event => {
          clearTimeout(timer);
          const detail = event.type === 'close' ? ` (WebSocket ${event.code}${event.reason ? ': ' + event.reason : ''})` : '';
          const error = Error('Audio decoder connection closed' + detail + '.');
          if (!this.closed && !this.error) this.fail(error.message);
          reject(error);
        };
        this.socket.onerror = failed; this.socket.onclose = failed;
      });
      if (this.closed) throw Error('Audio session closed.');
      this.rfb.log?.({event:this.protocol + '-audio-ready',reason:'Web Audio '+this.context.state});
    }
    wake() {
      this.quiet = false;
      if (this.idle) {
        this.idle = false;
        this.resuming = true;
        this.watchInput(true);
        this.context.resume().catch(() => {}).finally(() => {
          this.resuming = false;
          if (!this.closed && !this.error) this.outputStateChanged();
        });
      }
    }
    receive(packet) {
      if (!this.ready || this.closed) return;
      this.wake();
      this.timing.gap('authenticatedPacketGap'); this.timing.count('authenticatedPackets');
      this.packets.receive(packet); this.inputPackets = this.packets.received;
      this.flush();
    }
    flush() {
      if (this.closed || !this.ready || this.socket.readyState !== WebSocket.OPEN) return;
      this.updateBufferOverlay();
      // In-order packets go straight to the decoder. Only a sequence gap
      // needs a deadline, even if the sender goes silent immediately after it.
      const remaining = this.packets.flush(bytes => {
        this.timing.gap('aacSendGap');
        this.socket.send(bytes);
      }, () => this.socket.bufferedAmount <= 16384);
      if (this.timer !== undefined) {
        clearTimeout(this.timer);
        this.timer = undefined;
      }
      if (remaining !== undefined) this.timer = setTimeout(() => this.flush(), Math.ceil(remaining));
    }
    maintain() {
      if (this.closed || !this.ready) return;
      // Stop the output device clock only after a full maintenance interval
      // without audio and after the last scheduled source has finished.
      if (this.quiet && !this.sources.size && !this.idle && !this.resuming && this.context.state === 'running') {
        this.idle = true;
        this.nextTime = 0;
        this.resetBuffer();
        this.context.suspend().catch(() => { this.idle = false; });
      }
      this.quiet = true;
      this.updateBufferOverlay();
      const now = performance.now();
      const timing = this.timing.take();
      if (timing) this.rfb.log?.({event: this.protocol + '-audio-browser-timing', reason: JSON.stringify({
        ...timing, queueDrops: this.packets.dropped, sequenceGaps: this.packets.gaps})});
      if (this.timing.enabled && now-(this.lastProgress||0)>5000) {
        this.lastProgress=now;
        this.rfb.log?.({event:this.protocol + '-audio-progress',reason:
          (this.inputPackets||0)+' authenticated packets, '+(this.decodedBlocks||0)+' PCM blocks, '+
          (this.audibleBlocks||0)+' non-silent blocks, '+(this.underruns||0)+' underruns; Web Audio '+this.context.state});
      }
    }
    // Only the exposed edges of an RDP stream get a short ramp. As long
    // as the next packet arrives in time, cancel the pending fade so the
    // two blocks join at full volume. One gain node serves the whole stream.
    rdpOutput(when, end, reset) {
      if (!this.envelope) {
        this.envelope = this.context.createGain();
        this.envelope.connect(this.output);
      }
      const gain = this.envelope.gain;
      const fade = Math.min(.002, (end - when) / 2);
      if (reset) {
        gain.cancelScheduledValues(when - fade);
        gain.setValueAtTime(1, when - fade);
        gain.linearRampToValueAtTime(0, when);
      }
      if (!reset && when === this.nextTime && this.fadeAt > this.context.currentTime) {
        gain.cancelScheduledValues(this.fadeAt);
      } else {
        gain.setValueAtTime(0, when);
        gain.linearRampToValueAtTime(1, when + fade);
      }
      this.fadeAt = end - fade;
      gain.setValueAtTime(1, this.fadeAt);
      gain.linearRampToValueAtTime(0, end);
      return this.envelope;
    }
    play(bytes) {
      // AudioContext time stands still until resume completes. Queue the
      // first block against that clock so even one short sound survives.
      const signed = bytes[0] === 2;
      const samples = (bytes.length - 12) / (signed ? 2 : 4);
      if ((this.context.state !== 'running' && !this.resuming) || samples <= 0 || !Number.isInteger(samples)) return;
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const rate = view.getUint32(4, true), channels = view.getUint32(8, true);
      const rates = signed ? [22050, 24000, 44100, 48000] : [24000, 48000];
      if (!rates.includes(rate) || ![1, 2].includes(channels) || samples > (signed ? 32768 : 8192)) throw Error('Invalid audio output block.');
      const pcm = signed ? new Int16Array(bytes.buffer, bytes.byteOffset + 12, samples)
        : new Float32Array(bytes.buffer, bytes.byteOffset + 12, samples);
      const scale = signed ? 1 / 32768 : 1;
      if (!pcm.length || pcm.length % channels) return;
      this.decodedBlocks=(this.decodedBlocks||0)+1;
      const silent = !pcm.some(sample => Math.abs(sample) * scale > .001);
      if (!silent) this.audibleBlocks = (this.audibleBlocks || 0) + 1;
      const now = this.context.currentTime;
      this.timing.observe('scheduledAhead', Math.max(0, (this.nextTime - now) * 1000));
      const duration = pcm.length / channels / rate;
      const plan = this.buffering.plan(now, duration, silent, this.nextTime);
      this.timing.observe('bufferTarget', this.buffering.target * 1000);
      if (plan.drop) {
        this.timing.count(plan.drop === 'silence' ? 'silentBlocksTrimmed' : 'playbackBacklogDrops');
        if (plan.drop === 'silence') this.timing.count('silentMillisecondsTrimmed', duration * 1000);
        return;
      }
      if (!silent) this.rfb.lastAudibleAt = Date.now();
      if (plan.reset) {
        this.timing.count('playbackBacklogResets');
        this.timing.count('backlogMillisecondsDiscarded',
          Math.max(0, this.nextTime - plan.when) * 1000 + plan.offset * 1000);
        for (const source of this.sources) source.stop(plan.when);
        this.sources.clear();
      }
      const buffer = this.context.createBuffer(channels, pcm.length / channels, rate);
      for (let channel = 0; channel < channels; channel++) {
        const output = buffer.getChannelData(channel);
        for (let frame = 0; frame < output.length; frame++) output[frame] = pcm[frame * channels + channel] * scale;
      }
      const source = this.context.createBufferSource();
      source.buffer = buffer;
      const when = plan.when;
      const offset = plan.offset || 0;
      const end = when + (buffer.duration - offset) / plan.playbackRate;
      source.connect(signed ? this.rdpOutput(when, end, plan.reset) : this.output);
      source.playbackRate.value = plan.playbackRate;
      this.timing.observe('playbackRate', plan.playbackRate);
      this.sources.add(source); source.onended = () => { this.sources.delete(source); source.disconnect(); };
      // Keep adjacent PCM blocks contiguous. Replenish a short cushion only
      // when starting or after playback has actually exhausted its queue.
      if (plan.underrun) {
        this.underruns = (this.underruns || 0) + 1; this.timing.count('underruns');
        this.timing.observe('playbackStarvation', (now - this.nextTime) * 1000);
      }
      source.start(when, offset);
      // Resampling a fractional block can otherwise overlap the next
      // source by one output sample, producing a spike even without a gap.
      if (signed) source.stop(end);
      this.nextTime = end;
      if (this.rfb.showAudioBuffer) this.updateBufferOverlay();
    }
    fail(reason) {
      if (this.closed || this.error) return;
      this.error = reason; this.ready = false; clearTimeout(this.timer); this.packets.clear();
      for (const source of this.sources) source.stop(); this.sources.clear();
      this.acknowledgements?.close(); this.socket?.close(); this.closeOutput();
      this.updateBufferOverlay(true);
      this.rfb.log?.({event: this.protocol + '-audio-error', reason});
    }
    close() {
      if (this.closed) return;
      this.closed = true; this.ready = false; clearTimeout(this.timer); this.packets.clear();
      this.bufferOverlay?.remove(); this.bufferOverlay = null;
      for (const source of this.sources) source.stop(); this.sources.clear();
      this.acknowledgements?.close(); this.socket?.close(); this.closeOutput();
    }
  }
  window.RelayApple.AudioPlayback = AudioPlayback;
})();
