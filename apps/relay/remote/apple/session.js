// Apple sessions use the same canvas, input and ordinary RFB rectangle parser.
// This layer owns the account handshake, encrypted records and vendor messages.
(() => {
  const Apple = window.RelayApple;
  const {join, number, Fields} = Apple;
  class AppleRFB extends window.RelayRFB {
    constructor(options) {
      let session;
      super({...options, send: bytes => session.sendControl(bytes),
        softwareCanvas: options.encodingChoice?.encoding !== 'Zlib' || !options.gtkAcceleratedRendering,
        log: entry => options.log?.({...entry, ...(session?.videoActive ? {...session.video.rates(), encoding: session.video.encoding} : {}),
          logicalWidth: session?.logicalWidth, logicalHeight: session?.logicalHeight})});
      session = this;
      this.pointerInPixels = ['H.264', 'HEVC'].includes(options.encodingChoice?.encoding);
      this.rawSend = options.send; this.username = options.username;
      this.socketURL = options.socketURL;
      this.audioURL = options.audioURL;
      this.failedEncodings = options.failedEncodings || [];
      this.clipboardEnabled = !!options.clipboard && options.clipboardEnabled !== false;
      this.remoteDevice = info => {
        this.remoteMediaRenewal = info?.mediaRenewal === true;
        options.remoteDevice?.(info);
      };
      this.encodingChoice = options.encodingChoice;
      this.gtkAcceleratedRendering = options.gtkAcceleratedRendering === true;
      this.captureCodec = options.captureCodec;
      this.videoFallback = options.videoFallback;
      this.videoCapture = options.videoCapture;
      this.preserveResolution = options.preserveResolution === true;
      this.state = 'apple-handshake'; this.authentication = 'Mac account (RSA-SRP)';
      this.stream = new Apple.ByteStream(() => this.drain?.());
      this.outgoing = Promise.resolve(); this.outgoingBytes = 0;
      this.setDesktopSize(options.displaySize?.width || 3840, options.displaySize?.height || 2160);
      this.start().catch(error => this.fail(error.message));
    }
    get transportBytes() { return this.stream.consumed; }
    feed(bytes) {
      if (this.state === 'closed') return;
      // The shared decoder calls feed(empty) after asynchronous ZRLE inflation.
      if (!bytes.length) { super.feed(bytes); return; }
      try { this.stream.feed(bytes); } catch (error) { this.fail(error.message); }
    }
    async start() {
      const banner = new TextDecoder().decode(await this.stream.read(12));
      if (banner !== 'RFB 003.889\n') throw Error('This server does not offer Apple Screen Sharing');
      this.minor = 889; this.rawSend(Apple.text(banner)); this.summary('version');
      const count = await this.stream.number(1), types = await this.stream.read(count);
      if (!types.includes(33)) throw Error('This Mac does not offer RSA-SRP account authentication');
      const password = this.password; this.password = '';
      this.summary('apple-authenticating');
      const wrapKey = await Apple.authenticate({stream: this.stream, send: this.rawSend,
        username: this.username, password, log: entry => this.log?.(entry), progress: event => {
          this.authenticationStage = event;
          this.summary(event);
        }});
      this.authenticationStage = null;
      if (this.state === 'closed') { wrapKey.fill(0); return; }
      this.records = new Apple.Records(wrapKey); this.summary('authentication');
      this.rawSend(number(0xc1, 1));
      const init = new Fields(await this.stream.read(24));
      const width = init.number(2), height = init.number(2);
      init.take(16);
      const nameLength = init.number(4);
      if (nameLength > 65536) throw Error('Invalid Apple desktop name');
      this.name = new TextDecoder().decode(await this.stream.read(nameLength));
      // Only hosts explicitly advertising our extension receive its control
      // message. Ordinary Apple servers and older Relay Remote hosts do not.
      this.remoteVideoPause = this.name === 'Relay Remote [video-pause=1]';
      if (this.remoteVideoPause) this.name = 'Relay Remote';
      // Android applies each RFB wheel step as a full scroll event. The
      // higher sensitivity used for macOS makes one notch jump a whole page.
      if (this.name === 'Relay Remote') this.wheelPixelsPerStep = 120;
      this.nativeDesktopSize = {width,height};
      if (this.preserveResolution && width && height) this.setDesktopSize(width,height);
      this.log?.({event: 'apple-server-init', width, height});
      // A virtual display can disappear between Apple sessions. Complete the
      // setup even when ServerInit has no usable display yet; 0x1d below creates
      // it again. The viewer remains hidden until actual pixels arrive.
      if (width && height && width * height <= 16777216) this.resize(width, height);
      else this.resize(3840, 2160);
      // Send this short prelude as one write, before enabling record framing.
      this.rawSend(join(Apple.viewerInfo(), number(0x12, 1), number(0, 1),
        number(1, 2), number(1, 2), number(1, 2), number(1, 4)));
      const setup = new Fields(await this.stream.read(16));
      if (setup.number(1) !== 0) throw Error('Expected Apple encryption update');
      setup.take(1);
      if (setup.number(2) !== 1) throw Error('Invalid Apple encryption update count');
      const geometry = setup.take(8);
      if (geometry.some(value => value !== 0) || setup.number(4) !== 0x44f) throw Error('Expected Apple encryption key');
      await this.records.rekey(await this.stream.read(36));
      if (this.state === 'closed') return;
      this.summary('apple-encrypted');
      // This acknowledgement is the last cleartext client message.
      this.rawSend(join(number(0x12, 1), number(0, 1), number(2, 2), number(1, 2), number(0, 2)));
      this.state = 'messages';
      this.sendDisplaySize();
      this.sendControl(Apple.encodings(false, this.encodingChoice?.encoding || this.encodingPreference, this.remoteVideoPause));
      this.sendControl(Apple.pixelFormat());
      this.sendControl(Apple.scaleFactor());
      this.sendControl(join(number(0x0a, 1), number(0, 1), number(1, 2)));
      this.connected = true;
      this.setClipboardEnabled(this.clipboardEnabled);
      this.request(false);
      this.videoConfiguration = (async () => {
        const choice = this.encodingChoice;
        const selected = this.videoCapture ? this.captureCodec : choice?.encoding || this.encodingPreference;
        // The native host selects one implementation per WebView process.
        // Failure reconnects with the next implementation, including when the
        // first choice was explicit. Never silently substitute a different one.
        if (selected === 'Zlib' && typeof DecompressionStream === 'function') return null;
        if (selected === 'H.264' || selected === 'HEVC') {
          const config = this.socketURL && (selected === 'H.264'
            ? await Apple.H264Decoder.configuration(choice || {}) : await Apple.HevcDecoder.configuration());
          if (config) return config;
        }
        throw Error('The installed WebView does not support ' + selected);
      })().then(config => {
        if (this.state !== 'closed') this.log?.({event: 'apple-video-capability',
          encoding: config ? config.codec.startsWith('avc1.') ? 'H.264' : 'HEVC' : 'Zlib',
          reason: this.encodingChoice?.description || 'Installed WebView decoder'});
        if (config && this.state !== 'closed' && this.socketURL) {
          this.videoConfig = config;
          const video = this.video = new Apple.VideoSession(this, config, this.socketURL);
          this.sendControl(Apple.encodings(true, this.encodingChoice?.encoding || this.encodingPreference, this.remoteVideoPause));
          video.start().catch(error => video.fail(error.message));
        }
        return config;
      }).catch(error => {
        if (this.state !== 'closed') {
          if (this.videoFallback) this.videoFallback(error.message, false, this.encodingChoice?.encoding);
          else this.fail(error.message);
        }
        return null;
      });
      this.summary('desktop');
      this.ready({width: this.width, height: this.height, name: this.name});
      while (this.state !== 'closed') {
        const length = await this.stream.number(2);
        if (!length || length % 16) throw Error('Invalid Apple encrypted record length');
        const body = await this.records.decode(await this.stream.read(length));
        if (this.state === 'closed') return;
        super.feed(body);
        // Keep crypto and native socket backpressure behind the rectangle
        // decoder. No unbounded decrypted-frame queue during asynchronous work.
        while (['inflating', 'apple-rekey'].includes(this.state)) await new Promise(resolve => { this.resumeParser = resolve; });
      }
    }
    request(incremental) {
      if (this.videoActive && this.remoteVideoPause) return;
      const encoding = this.videoCapture ? this.captureCodec : this.encodingChoice?.encoding || this.encodingPreference;
      if (!this.remoteVideoPause && (this.video || ['H.264','HEVC'].includes(encoding))) {
        // The control channel still carries layout/cursor metadata, but a full
        // framebuffer request competes with Apple's separate RTP video sender.
        // Use the minimal region from the first request, before video exists.
        this.lastUpdateRequest = Date.now();
        this.sendControl(Uint8Array.of(3, Number(incremental), 0, 0, 0, 0, 0, 1, 0, 1));
        return;
      }
      super.request(incremental, false);
    }
    setUpdateVisible(visible) {
      super.setUpdateVisible(visible);
      this.video?.setVisible(visible);
    }
    setVideoTransmission(visible) {
      if (!this.remoteVideoPause || !this.connected || this.state === 'closed' ||
          this.videoTransmission === visible) return;
      this.videoTransmission = visible;
      this.sendControl(Uint8Array.of(0x22, 1, visible ? 1 : 0, 0));
      this.log?.({event:'relay-video-transmission', visible,
        reason:visible ? 'Requested Android video resume' : 'Requested Android video pause'});
    }
    setDesktopSize(width, height) {
      if (this.state === 'closed') return;
      if (!Number.isFinite(width) || !Number.isFinite(height) || width < 64 || height < 64)
        throw Error('Invalid Apple desktop dimensions');
      // The decoder bounds allocations to 16 megapixels; codecs need even sizes.
      const scale = Math.min(1, 8192 / width, 8192 / height, Math.sqrt(16777216 / (width * height)));
      width = Math.max(64, Math.floor(width * scale / 2) * 2);
      height = Math.max(64, Math.floor(height * scale / 2) * 2);
      if (this.requestedDisplay?.width === width && this.requestedDisplay?.height === height) return;
      this.requestedDisplay = {width, height};
      if (this.connected) this.sendDisplaySize();
    }
    sendDisplaySize() {
      const {width, height} = this.requestedDisplay;
      this.displayRequestGeneration = (this.displayRequestGeneration || 0) + 1;
      this.displayResizeUntil = Date.now() + 5000;
      this.sendControl(Apple.displayConfiguration(width, height));
      this.log?.({event:'apple-display-request', width, height});
    }
    resize(width, height) {
      const changed = width !== this.width || height !== this.height;
      super.resize(width, height);
      if (!changed || !this.video || this.video.closed) return;
      // Relay Remote itself restarts the encoder on rotation, preserving
      // the negotiated transport. Its next keyframe carries the new size.
      if (this.remoteVideoPause) {
        if (this.video.established && !this.video.paused)
          this.video.recover(this.video.remoteSource, 'Android display changed');
        return;
      }
      if (!this.video.established && this.video.displayRequestGeneration === this.displayRequestGeneration) {
        // ServerInit can describe the old physical screen. The first layout
        // confirms the display requested before this media offer; it must not
        // retire that offer while the Mac is still answering it. A newer user
        // display request has a different generation and still renegotiates.
        this.log?.({event:'apple-video-initial-layout', width, height,
          reason:'Initial display confirmation retains the pending media negotiation'});
        return;
      }
      // Both standard DesktopSize and Apple's display-layout messages reach
      // here. The Mac can stop the old stream on a display change, so a
      // keyframe request alone cannot recover it. Keep control/input connected.
      this.displayResizeUntil = Date.now() + 5000;
      this.log?.({event:'apple-video-resize', width, height, reason:'Display changed; renegotiating media'});
      this.restartVideoForDisplay().catch(error => this.fail(error.message));
    }
    parkMedia() {
      if (!this.connected || this.state === 'closed' || !this.videoConfig || !this.video ||
          this.name === 'Relay Remote') return false;
      this.mediaParked = true;
      this.awaitingIdleFrame = false;
      this.setUpdateVisible(false);
      return true;
    }
    async resumeMedia() {
      if (!this.mediaParked || !this.connected || this.state === 'closed')
        throw Error('Apple media has no parked control connection');
      this.mediaParked = false;
      if (this.video.closed) throw Error('Apple media connection closed while idle');
      this.awaitingIdleFrame = true;
      // This edge activation is real user activity. Wake a blank display
      // without forwarding a click or a key from the connecting panel.
      this.inputBlocked = false;
      try {
        const x = this.x, y = this.y;
        this.pointer(x < this.width - 1 ? x + 1 : x - 1, y, 0, false);
        this.pointer(x, y, 0, false);
        this.recordUserInput();
      } finally { this.inputBlocked = true; }
      this.setUpdateVisible(true);
      // A still picture can be healthy. If neither UDP path has delivered
      // anything for the health interval, do not wait for a keyframe on it.
      const video = this.video;
      const lastMedia = Math.max(video.reception.audio.lastReceived ?? 0,
        video.reception.video.lastReceived ?? 0, video.lastVideoPacket ?? video.started);
      if (video.established && performance.now() - lastMedia >= 30000)
        video.renewMedia('Both media paths silent at display wake');
    }
    closeVideo() {
      const old = this.video;
      if (old.closed) return;
      const sockets = [old.audio?.socket, old.video?.socket].filter(Boolean);
      const closed = sockets.map(socket => new Promise(resolve => {
        if (socket.readyState === WebSocket.CLOSED) resolve();
        else socket.addEventListener('close', resolve, {once:true});
      }));
      // The compositor owns the last desktop picture. Preserve it on the
      // underlying canvas before removing the video element during renewal.
      const element = old.presentation?.element;
      if (element?.readyState >= 2 && element.videoWidth && element.videoHeight) {
        try { this.context.drawImage(element, 0, 0, this.canvas.width, this.canvas.height); }
        catch (error) { this.log?.({event:'apple-video-retain-frame', reason:error.message}); }
      }
      old.close(); this.videoActive = false;
      // Wait for the local bridge to release its ports before the next offer.
      this.videoPortsReleased = Promise.race([Promise.all(closed), new Promise(resolve => setTimeout(resolve,1000))]);
    }
    async restartVideoForDisplay(hardwareAcceleration, options = {}) {
      if (!this.video || !this.videoConfig || this.state === 'closed') return;
      if (options.expected && options.expected !== this.video) return;
      const generation = this.videoRestartGeneration = (this.videoRestartGeneration || 0) + 1;
      this.closeVideo();
      await this.videoPortsReleased;
      if (this.state === 'closed' || this.videoRestartGeneration !== generation) return;
      const config = {...this.videoConfig};
      if (hardwareAcceleration) config.hardwareAcceleration = hardwareAcceleration;
      this.videoConfig = config;
      const receptionOnly = options.preservePaused && this.updateVisible === false;
      const video = this.video = new Apple.VideoSession(this,config,this.socketURL,
        {receptionOnly, transportRecovery:options.transportRecovery === true});
      this.sendControl(Apple.encodings(true,this.encodingChoice?.encoding || this.encodingPreference,this.remoteVideoPause));
      await video.start().catch(error => video.fail(error.message, options.transportRecovery === true));
    }
    setClipboardEnabled(enabled) {
      this.localClipboardRevision = (this.localClipboardRevision || 0) + 1;
      this.pendingClipboard = this.latestClipboard = null;
      this.clipboardEnabled = !!enabled && !!this.clipboard;
      if (!this.connected || this.state === 'closed') return;
      this.sendControl(Uint8Array.of(0x15, 0, 0, this.clipboardEnabled ? 1 : 2, 0, 0, 0, 0));
      if (this.clipboardEnabled) this.fetchClipboard();
    }
    fetchClipboard() {
      if (this.clipboardEnabled) this.sendControl(Uint8Array.of(0x0b, 0, 0, 0, 0, 0, 0, 0));
    }
    async receiveClipboard(bytes, expected) {
      // Decode independently of the protocol parser. Keep one active decode
      // and only the newest waiting copy, so rapid changes cannot grow a queue.
      this.pendingClipboard = this.latestClipboard = {bytes, expected};
      if (this.clipboardDecoding) return;
      this.clipboardDecoding = true;
      try {
        while (this.pendingClipboard && this.clipboardEnabled && this.state !== 'closed') {
          const job = this.pendingClipboard;
          this.pendingClipboard = null;
          try {
            const text = await Apple.decodeClipboard(job.bytes, job.expected);
            if (job === this.latestClipboard && text !== null && this.clipboardEnabled && this.state !== 'closed') {
              this.clipboard?.(text);
            }
          } catch (_) {
            if (job === this.latestClipboard && this.clipboardEnabled && this.state !== 'closed') {
              this.log?.({event: 'clipboard-error', reason: 'Cannot decode Apple clipboard content'});
            }
          }
        }
      } finally {
        this.clipboardDecoding = false;
        this.pendingClipboard = this.latestClipboard = null;
      }
    }
    sendClipboard(text) {
      if (!this.connected || !this.clipboardEnabled || this.state === 'closed') return false;
      const revision = this.localClipboardRevision = (this.localClipboardRevision || 0) + 1;
      if (typeof text !== 'string' && !text?.format) {
        return Apple.encodeClipboardImage(text).then(image => {
          if (revision !== this.localClipboardRevision) return false;
          return this.sendClipboard(image);
        });
      }
      const packet = Apple.clipboardPacket(text);
      if (!packet || this.outgoingBytes + packet.length > Apple.clipboardQueueLimit) return false;
      this.sendControl(packet);
      return true;
    }
    key(symbol, down) {
      // Relay Remote's Android endpoint uses ordinary RFB modifier semantics.
      if (this.name === 'Relay Remote') return super.key(symbol, down);
      this.keyboardTranslation ??= new Apple.Keyboard();
      super.key(this.keyboardTranslation.translate(symbol, down), down);
    }
    releaseKeys() {
      // RFB holds the transmitted symbols, so release those without translating
      // again; a modifier may have been released before its printable key.
      for (const symbol of [...this.keys]) super.key(symbol, false, false);
      this.keyboardTranslation?.clear();
    }
    wheel(dx, dy, mode) {
      // One local wheel event can generate hundreds of six-byte RFB messages.
      // Send its complete press/release sequence in one encrypted record.
      this.wheelPackets = [];
      try { super.wheel(dx, dy, mode); }
      finally {
        const packets = this.wheelPackets;
        this.wheelPackets = undefined;
        if (packets.length) this.queueControl(join(...packets), true);
      }
    }
    sendControl(bytes) {
      if (this.state === 'closed') return;
      // Apple uses bit 1 for right and bit 2 for middle, opposite ordinary RFB.
      // Keep shared input state in RFB order; translate only at Apple's boundary.
      if (bytes.length === 6 && bytes[0] === 5) {
        bytes = bytes.slice();
        const buttons = bytes[1];
        bytes[1] = (buttons & ~6) | ((buttons & 2) << 1) | ((buttons & 4) >> 1);
        if (this.wheelPackets) { this.wheelPackets.push(bytes); return; }
      }
      this.queueControl(bytes);
    }
    queueControl(bytes, wheel = false) {
      const queuedAt = wheel ? performance.now() : 0;
      // Images are bounded independently of text. Cipher records drain through
      // the transport before another large record is sent; no bulk queue flood.
      if (this.outgoingBytes + bytes.length > Apple.clipboardQueueLimit) { this.fail('Apple outgoing queue exceeds limit'); return; }
      this.outgoingBytes += bytes.length;
      this.outgoing = this.outgoing.then(async () => {
        if (this.state === 'closed') return;
        // A clipboard message may span cipher records. Keep all its fragments
        // together in this queue so key/pointer packets cannot enter its body.
        for (let offset = 0; offset < bytes.length && this.state !== 'closed'; offset += 65498) {
          const encrypted = await this.records.encode(bytes.subarray(offset, offset + 65498));
          if (this.state !== 'closed') await this.rawSend(encrypted);
        }
        if (wheel && performance.now() - queuedAt >= 250 &&
            (!this.lastSlowWheel || performance.now() - this.lastSlowWheel >= 1000)) {
          this.lastSlowWheel = performance.now();
          this.log?.({event:'apple-wheel-delay', reason:Math.round(this.lastSlowWheel - queuedAt) +
            ' ms from wheel enqueue to transport write; ' + bytes.length / 6 + ' pointer messages'});
        }
      }).catch(error => this.fail(error.message)).finally(() => { this.outgoingBytes -= bytes.length; });
    }
    // Use the shared RFB incremental request pipeline for this framebuffer
    // backend. Apple's automatic-update mode delivered only the initial frame
    // on the live Mac; suppressing requests left a connected but frozen view.
    step() {
      const bytes = this.buffer, view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
      if (this.state === 'apple-clipboard-skip') {
        if (!bytes.length) return false;
        const count = Math.min(bytes.length, this.clipboardSkipBytes);
        this.take(count);
        this.clipboardSkipBytes -= count;
        if (!this.clipboardSkipBytes) this.state = 'messages';
        return true;
      }
      if (this.state === 'messages' && bytes[0] === 0x14) {
        if (bytes.length < 4) return false;
        const length = view.getUint16(2);
        if (length > 4096) throw Error('Invalid Apple status message');
        if (bytes.length < length + 4) return false;
        const status = this.take(length + 4);
        if (length >= 4 && new DataView(status.buffer).getUint16(6) === 2) this.fetchClipboard();
        if (length >= 4 && new DataView(status.buffer).getUint16(6) === 11) {
          // Apple's user-session transition is an explicit reset signal. Keep
          // a neutral desktop while the replacement session sends its pixels.
          this.log?.({event:'apple-session-changed',reason:'Mac requested a user-session refresh'});
          this.resize(this.width, this.height); this.request(false);
        }
        return true;
      }
      if (this.state === 'messages' && bytes[0] === 0x1f) {
        if (bytes.length < 16) return false;
        const expected = view.getUint32(8), length = view.getUint32(12);
        if (length > Apple.clipboardWireLimit || expected > Apple.clipboardArchiveLimit || !this.clipboardEnabled) {
          // Screenshots and rich pasteboards can exceed the text-sharing limit.
          // Drain the framed body incrementally, without retaining/inflating it
          // or treating an unsupported clipboard format as a desktop failure.
          this.take(16);
          this.pendingClipboard = this.latestClipboard = null;
          this.clipboardSkipBytes = length;
          this.state = length ? 'apple-clipboard-skip' : 'messages';
          if (this.clipboardEnabled) this.log?.({event:'clipboard-error',
            reason:`Skipped oversized Apple clipboard (${expected} expanded bytes, ${length} wire bytes)`});
          return true;
        }
        if (bytes.length < 16 + length) return false;
        const packet = this.take(16 + length);
        if (!this.clipboardEnabled) return true;
        if (packet[2]) { this.fetchClipboard(); return true; }
        this.receiveClipboard(packet.subarray(16), expected);
        return true;
      }
      if (this.state === 'messages' && bytes[0] === 0 && bytes.length >= 4) this.framePainted = this.paintedPixels;
      if (this.state !== 'rectangles' || bytes.length < 12) return super.step();
      const encoding = view.getInt32(8);
      if (encoding === 0x54435052) {
        this.take(12);
        this.fail('Connection preempted by another viewer.', false);
        return false;
      }
      if (encoding === 6) {
        if (bytes.length < 16) return false;
        const x = view.getUint16(0), y = view.getUint16(2), width = view.getUint16(4), height = view.getUint16(6);
        const length = view.getUint32(12);
        if (!width || !height || x + width > this.width || y + height > this.height || length > 64 * 1024 * 1024) throw Error('Invalid Apple zlib rectangle');
        if (bytes.length < length + 16) return false;
        this.take(16); const compressed = this.take(length);
        this.encoding = 'Zlib'; this.state = 'inflating';
        this.zlib ??= new Apple.Zlib(detail => this.failZlib(detail));
        this.zlib.decode(compressed, width, height).then(image => {
          if (this.state === 'closed') return;
          this.paint(image, x, y); this.finishRectangle(); super.feed(new Uint8Array(0));
        }).catch(error => this.failZlib(error.message));
        return true;
      }
      if (encoding === 0x44f) {
        if (bytes.length < 48) return false;
        this.take(12); const payload = this.take(36);
        this.state = 'apple-rekey';
        this.outgoing = this.outgoing.then(() => this.records.rekey(payload)).then(() => {
          if (this.state === 'closed') return;
          this.finishRectangle(); super.feed(new Uint8Array(0));
        }).catch(error => this.fail(error.message));
        return true;
      }
      if (encoding === 0x450) {
        if (bytes.length < 20) return false;
        const length = view.getUint32(16);
        if (length > 1048576) throw Error('Apple cursor exceeds limit');
        if (bytes.length < 20 + length) return false;
        // Keep the normal local cursor while Apple's cursor cache is deferred.
        this.take(20 + length); this.finishRectangle(); return true;
      }
      if (![0x3f2, 0x451, 0x453, 0x455, 0x456].includes(encoding)) return super.step();
      if (bytes.length < 14) return false;
      const length = encoding === 0x453 ? 20 : view.getUint16(12);
      if (bytes.length < 14 + length) return false;
      this.take(14); const payload = this.take(length);
      if (encoding === 0x3f2) {
        const header = new DataView(payload.buffer,payload.byteOffset,payload.byteLength);
        const announcement = length >= 12 && header.getUint16(0) === 1 && header.getUint16(2) === 1;
        const video = this.video;
        let endpoint;
        if (announcement) {
          const previous = this.mediaAnnouncement;
          const changed = previous !== undefined && (previous.length !== payload.length ||
            previous.some((byte, index) => byte !== payload[index]));
          endpoint = {version:header.getUint16(0), type:header.getUint16(2),
            port:header.getUint16(8), change:previous === undefined ? 'initial' : changed ? 'changed' : 'same'};
          // Retain only the public endpoint record for comparison. Media
          // answers contain negotiation material and are not retained here.
          this.mediaAnnouncement = payload.slice();
        }
        this.log?.({event:announcement ? 'apple-media-announcement' : 'apple-video-answer',
          ...(endpoint ? {endpoint} : {}),
          reason:'Media message received (' + length + ' bytes); viewer ' +
            (this.updateVisible === false ? 'hidden' : 'visible') + '; video source ' + video?.remoteSource +
            '; pictures ' + (video?.packets?.pictures || 0) +
            (endpoint ? '; endpoint ' + JSON.stringify(endpoint) : '') + '; reception ' +
            JSON.stringify(video?.receptionSummary?.() || null)});
        // A Mac can restart its media sender on the same ports when its
        // display wakes. Renew a silent parked stream immediately, but leave
        // live video and the initial negotiation alone on repeated adverts.
        if (announcement && this.awaitingIdleFrame && video?.established &&
            performance.now() - video.lastVideoPacket >= 30000)
          video.renewMedia('Mac announced media after idle display wake');
      }
      if (encoding === 0x451) {
        const size = Apple.displayLayout(payload);
        this.resize(size.width, size.height);
        this.logicalWidth = size.logicalWidth; this.logicalHeight = size.logicalHeight;
        this.log?.({event: 'apple-display', ...size, scale: size.width / size.logicalWidth});
        this.ready({...size, name: this.name}); this.request(false);
      }
      this.finishRectangle(); return true;
    }
    paint(image, x, y) {
      // Decode any already-in-flight framebuffer data to preserve its stream,
      // but never let it overwrite a newer video picture.
      if (!this.videoActive) super.paint(image, x, y);
    }
    finishRectangle() {
      if (this.rectangles === 1 && this.framePainted === this.paintedPixels) {
        // Metadata alone is not a first desktop image. Keep the viewer hidden
        // until a framebuffer rectangle has actually been painted.
        this.rectangleCount++; this.rectangles = 0; this.transferStart = null; this.state = 'messages';
      } else super.finishRectangle();
      this.resumeParser?.(); this.resumeParser = null;
    }
    failZlib(reason) {
      if (this.state === 'closed') return;
      this.log?.({event: 'apple-encoding-fallback', encoding: 'Zlib', reason});
      if (this.videoFallback) this.videoFallback(reason, false, 'Zlib');
      else this.fail(reason);
    }
    authenticationFailure(message) {
      if (!this.authenticationStage || !/closed|disconnected/i.test(message)) return message;
      return this.authenticationStage === 'apple-srp-proof'
        ? 'Connection closed while verifying the password. Check the remote sharing password.'
        : 'Connection closed while checking the username and password. Check the remote sharing login.';
    }
    fail(message) {
      if (this.state === 'closed') return;
      message = this.authenticationFailure(message);
      // A connected session can be recreated after a stream failure. The Mac
      // also occasionally omits the expected encryption update during startup;
      // a fresh handshake recovers that case without changing credentials.
      const retryable = this.connected || message === 'Expected Apple encryption update';
      super.fail(message, retryable); this.disposeTransport();
    }
    disposeTransport() {
      this.pendingClipboard = this.latestClipboard = null;
      this.stream?.close(); this.records?.close(); this.zlib?.close();
      this.video?.close();
      this.resumeParser?.(); this.resumeParser = null;
    }
    close() { super.close(); this.disposeTransport(); }
  }
  window.RelayAppleRFB = AppleRFB;
})();
