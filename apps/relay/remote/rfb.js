// RFB 3.3/3.7/3.8. Remote pixels are data, never executable content.
// Prefer lossless ZRLE, with Hextile, CopyRect and Raw fallback.
(() => {
  const MAX_FRAME_BYTES = 64 * 1024 * 1024;
  function packet(length, fill) {
    const bytes = new Uint8Array(length);
    fill(new DataView(bytes.buffer), bytes);
    return bytes;
  }
  class RFB {
    constructor({rdpBitmap = false, audioURL, send, canvas, password, ready, error, clipboard, clipboardEnabled = true, clipboardEncoding = 'latin1', log, drain, encodingPreference = 'Auto', softwareCanvas = true, presentCompleteUpdates = false, wheelPixelsPerStep = 0.625, showSentKeys = true}) {
      Object.assign(this, {rdpBitmap, send, canvas, password, ready, error, clipboard, log, drain, encodingPreference, presentCompleteUpdates, wheelPixelsPerStep});
      this.clipboardEnabled = clipboardEnabled;
      this.clipboardEncoding = clipboardEncoding;
      this.context = canvas.getContext('2d', {alpha: false, willReadFrequently: softwareCanvas});
      this.queue = new Uint8Array(8192);
      this.offset = this.end = 0;
      this.state = 'version';
      this.connected = false;
      this.keys = new Set();
      this.showSentKeys = showSentKeys;
      this.buttons = 0;
      this.x = this.y = 0;
      this.lastNudge = Date.now();
      this.rectangles = 0;
      this.encodingsSeen = new Set();
      this.receivedBytes = this.frames = this.rectangleCount = this.keyEvents = this.pointerEvents = 0;
      this.inputDuringDecode = 0;
      this.paintedPixels = 0;
      this.lastPaint = {};
      this.lastSummary = 0;
      this.transferBytes = 0; this.transferMilliseconds = 0; this.transferStart = null;
      this.started = Date.now(); this.rateTime = this.started; this.rateBytes = 0; this.mbps = 0;
      this.rateFrames = 0; this.fps = 0;
      if (rdpBitmap && audioURL) {
        this.audioURL = audioURL;
        this.playback = new window.RelayApple.AudioPlayback(this);
        this.playback.start().catch(error => this.playback.fail(error.message));
      }
      if (typeof setInterval === 'function') this.statisticsTimer = setInterval(() => {
        if (this.width) this.summary('rate');
        this.keepAwakeTick();
        this.playback?.maintain();
      }, 1000);
    }
    feedBase64(text) {
      if (typeof Uint8Array.fromBase64 === 'function') {
        this.feed(Uint8Array.fromBase64(text));
        return;
      }
      const binary = atob(text), bytes = new Uint8Array(binary.length);
      // Older WebViews lack a native typed-array decoder. Avoid the string
      // iterator and one mapping callback per byte on that fallback path.
      for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
      this.feed(bytes);
    }
    feed(bytes) {
      if (this.state === 'closed') return;
      this.receivedBytes += bytes.length;
      if (Date.now() - this.lastSummary >= 1000) { this.summary(this.frames ? 'receiving' : 'receiving-first-frame'); this.lastSummary = Date.now(); }
      try {
        if (this.buffer.length + bytes.length > MAX_FRAME_BYTES + 1048576) throw Error('VNC input exceeds buffer limit');
        const remaining = this.end - this.offset;
        if (!remaining) this.offset = this.end = 0;
        else if (this.end + bytes.length > this.queue.length && remaining + bytes.length <= this.queue.length) {
          this.queue.copyWithin(0, this.offset, this.end);
          this.offset = 0; this.end = remaining;
        }
        if (this.end + bytes.length > this.queue.length) {
          const capacity = Math.max(8192, Math.min(MAX_FRAME_BYTES + 1048576, Math.max(remaining + bytes.length, this.queue.length * 2)));
          const queue = new Uint8Array(capacity);
          queue.set(this.buffer); this.queue = queue;
          this.offset = 0; this.end = remaining;
        }
        this.queue.set(bytes, this.end); this.end += bytes.length;
        for (let count = 0; count < 131072 && this.step(); count++) {}
        this.drain?.();
      } catch (error) { this.fail(error.message); }
    }
    fail(message, retryable = false) {
      if (this.state === 'closed') return;
      this.connected = false; this.state = 'closed'; this.password = '';
      if (this.updateTimer !== undefined) clearTimeout(this.updateTimer);
      this.updateTimer = undefined;
      this.updatePending = false;
      if (typeof clearInterval === 'function') clearInterval(this.statisticsTimer);
      this.playback?.close();
      this.zrle?.close(); this.rdpVideo?.close(); this.rdpPaintQueue = [];
      this.error(message, retryable);
    }
    get buffer() { return this.queue.subarray(this.offset, this.end); }
    take(length) {
      const bytes = this.queue.slice(this.offset, this.offset + length);
      this.offset += length;
      return bytes;
    }
    summary(event) {
      const now = Date.now(), elapsed = now - this.rateTime;
      if (elapsed >= 1000) {
        this.mbps = (this.receivedBytes - this.rateBytes) * 8 / (elapsed * 1000);
        this.fps = (this.frames - this.rateFrames) * 1000 / elapsed;
        this.rateBytes = this.receivedBytes; this.rateFrames = this.frames; this.rateTime = now;
      }
      this.log?.({event, version: this.minor, encoding: this.encoding, authentication: this.authentication, mbps: this.mbps, fps: this.fps, averageMbps: (this.transferBytes + (this.transferStart === null ? 0 : this.receivedBytes - this.transferByteStart)) * 8 / (Math.max(1, this.transferMilliseconds + (this.transferStart === null ? 0 : now - this.transferStart)) * 1000), width: this.width, height: this.height, receivedBytes: this.receivedBytes, frames: this.frames, rectangles: this.rectangleCount, keyEvents: this.keyEvents, pointerEvents: this.pointerEvents, inputDuringDecode: this.inputDuringDecode, paintedPixels: this.paintedPixels, ...this.lastPaint});
    }
    security(type) {
      this.authentication = type === 1 ? 'None' : type === 2 ? 'VNC password' : 'Unsupported';
      this.summary('authentication');
      if (type === 1) {
        this.password = '';
        if (this.minor === 3) { this.send(new Uint8Array([1])); this.state = 'init'; }
        else this.state = 'result';
      } else if (type === 2) this.state = 'challenge';
      else throw Error('VNC server requires unsupported authentication. Enable its VNC-password option.');
    }
    resize(width, height) {
      if (!width || !height || width * height * 4 > MAX_FRAME_BYTES) throw Error('Unsupported VNC desktop size');
      this.width = width; this.height = height;
      const resize = () => {
        this.canvas.width = width; this.canvas.height = height;
        this.context.imageSmoothingEnabled = false;
        // Resizing clears the canvas before the replacement desktop arrives.
        this.context.fillStyle = '#808080';
        this.context.fillRect(0, 0, width, height);
      };
      if (this.rdpVideo) this.queueRdpPaint(resize); else resize();
    }
    step() {
      const bytes = this.buffer, view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      if (this.state === 'version') {
        if (bytes.length < 12) return false;
        const version = String.fromCharCode(...this.take(12));
        if (!/^RFB 003\.\d{3}\n$/.test(version)) throw Error('Not a supported VNC server');
        // A Mac can also accept an explicitly configured legacy VNC password.
        // Retain its greeting only until authentication succeeds.
        this.appleGreeting = version === 'RFB 003.889\n';
        this.minor = Number(version.slice(8, 11)) >= 8 ? 8 : Number(version.slice(8, 11)) >= 7 ? 7 : 3;
        this.send(new TextEncoder().encode(`RFB 003.00${this.minor}\n`));
        this.summary('version');
        this.state = 'security'; return true;
      }
      if (this.state === 'security') {
        if (this.minor === 3) {
          if (bytes.length < 4) return false;
          const type = view.getUint32(0); this.take(4);
          if (!type) { this.state = 'reason'; return true; }
          this.security(type); return true;
        }
        if (!bytes.length) return false;
        const count = bytes[0];
        if (!count) { this.take(1); this.state = 'reason'; return true; }
        if (bytes.length < count + 1) return false;
        const types = this.take(count + 1).subarray(1);
        const type = types.includes(2) ? 2 : types.includes(1) ? 1 : 0;
        if (!type) throw Error('VNC server requires unsupported authentication. Enable its VNC-password option.');
        this.send(new Uint8Array([type])); this.security(type); return true;
      }
      if (this.state === 'challenge') {
        if (bytes.length < 16) return false;
        if (!this.password) throw Error('A VNC password is required');
        const key = Uint8Array.from(this.password.slice(0, 8), char => char.charCodeAt(0));
        const cipher = window.RelayDES.importKey(key);
        this.send(cipher.encrypt({}, this.take(16)));
        key.fill(0); this.password = ''; this.state = 'result'; return true;
      }
      if (this.state === 'result') {
        if (bytes.length < 4) return false;
        const result = view.getUint32(0); this.take(4);
        if (result) { if (this.minor === 8) this.state = 'reason'; else throw Error('VNC authentication failed'); }
        else { this.send(new Uint8Array([1])); this.state = 'init'; }
        return true;
      }
      if (this.state === 'reason') {
        if (bytes.length < 4) return false;
        const length = view.getUint32(0);
        if (length > 65536) throw Error('Invalid VNC error length');
        if (bytes.length < 4 + length) return false;
        this.take(4); throw Error(new TextDecoder().decode(this.take(length)) || 'VNC connection rejected');
      }
      if (this.state === 'init') {
        if (bytes.length < 24) return false;
        const length = view.getUint32(20);
        if (length > 65536) throw Error('Invalid VNC desktop name');
        if (bytes.length < 24 + length) return false;
        this.resize(view.getUint16(0), view.getUint16(2));
        this.take(24); this.name = new TextDecoder().decode(this.take(length));
        this.send(packet(20, (data, output) => {
          output[0] = 0; output[4] = 32; output[5] = 24; output[6] = 0; output[7] = 1;
          data.setUint16(8, 255); data.setUint16(10, 255); data.setUint16(12, 255);
          output[14] = 0; output[15] = 8; output[16] = 16;
        }));
        const preferred = {ZRLE: 16, Hextile: 5, Raw: 0}[this.encodingPreference];
        if (preferred === 16 && !window.RelayZRLE) throw Error('This WebView does not support ZRLE decompression');
        // Raw is mandatory in RFB; CopyRect is an auxiliary operation, not a codec.
        const encodings = preferred === undefined ? window.RelayZRLE ? [16, 5, 1, 0] : [5, 1, 0]
          : preferred === 0 ? [0] : [preferred, 1, 0];
        encodings.push(-223); // DesktopSize remains available to older viewers.
        if (globalThis.RelayDisplays) encodings.push(-308); // ExtendedDesktopSize.
        this.send(packet(4 + encodings.length * 4, data => {
          data.setUint8(0, 2); data.setUint16(2, encodings.length);
          encodings.forEach((encoding, index) => data.setInt32(4 + index * 4, encoding));
        }));
        this.summary('desktop');
        this.appleGreeting = false;
        this.connected = true;
        this.state = 'messages'; this.request(false);
        this.ready({width: this.width, height: this.height, name: this.name}); return true;
      }
      if (this.state === 'hextile') return this.hextileTile();
      if (this.state === 'rectangles') {
        if (bytes.length < 12) return false;
        const x = view.getUint16(0), y = view.getUint16(2), width = view.getUint16(4), height = view.getUint16(6), encoding = view.getInt32(8);
        if (encoding===0x54434944 && this.remoteDevice) {
          if (bytes.length<16) return false;
          const length=view.getUint32(12);
          if (length>4096) throw Error('Remote device identity exceeds limit');
          if (bytes.length<16+length) return false;
          this.take(16);
          this.remoteDevice(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(this.take(length))));
          this.state=--this.rectangles ? 'rectangles' : 'messages';
          return true;
        }
        // H.264 control messages share the private graphics encoding. Preserve
        // the last painted codec until a new picture supplies its actual name.
        if (encoding >= 0 && encoding !== 0x524448)
          this.encoding = ({0:'Raw', 1:'CopyRect', 5:'Hextile', 16:'ZRLE',
            [0x524447]:'Progressive', [0x524450]:'RDP bitmap'})[encoding] || String(encoding);
        if (!this.encodingsSeen.has(encoding)) { this.encodingsSeen.add(encoding); this.summary('encoding'); }
        if (encoding === -308) {
          if (bytes.length < 16) return false;
          const count = bytes[12], length = 16 + count * 16;
          if (bytes.length < length) return false;
          // A rejected client resize has no usable layout. Relay itself only
          // observes the layout; it never requests a remote configuration change.
          if (x !== 1 || y === 0) {
            const screens = [];
            for (let index = 0; index < count; index++) {
              const offset = 16 + index * 16;
              screens.push({id: view.getUint32(offset), x: view.getUint16(offset + 4), y: view.getUint16(offset + 6),
                width: view.getUint16(offset + 8), height: view.getUint16(offset + 10), flags: view.getUint32(offset + 12)});
            }
            this.screens = globalThis.RelayDisplays.validate(screens, width, height);
            if (width !== this.width || height !== this.height) this.resize(width, height);
            this.ready({width, height, name: this.name, screens: this.screens});
          }
          this.take(length);
        } else if (encoding === -223) {
          this.take(12); this.resize(width, height);
          this.screens = undefined;
          this.ready({width, height, name: this.name});
        } else {
          if (!width || !height || x + width > this.width || y + height > this.height) throw Error('Invalid VNC rectangle');
          if (encoding === 0x524448 && this.rdpBitmap) {
            if (bytes.length < 16) return false;
            const length = view.getUint32(12);
            if (length > 64 * 1024 * 1024) throw Error('RDP graphics update exceeds limit');
            if (bytes.length < 17) return false;
            if (bytes[16] !== 8 && length > 16 * 1024 * 1024) throw Error('RDP H.264 update exceeds limit');
            if (bytes.length < 16 + length) return false;
            this.take(16);
            this.rdpVideo ??= new window.RelayRdpVideo(this.rdpVideoConfig,
              (frame, regions, left, top, latency) => {
                for (const region of regions) {
                  this.context.drawImage(frame, region.left, region.top, region.width, region.height,
                    left + region.left, top + region.top, region.width, region.height);
                  this.paintedPixels += region.width * region.height;
                  this.lastPaint = {paintX:left + region.left, paintY:top + region.top,
                    paintWidth:region.width, paintHeight:region.height, decodeMilliseconds:latency};
                }
                this.encoding = 'H.264';
              }, summary => this.log?.(summary), detail => this.fail(detail),
              (pixels, region, left, top, latency, codec) => {
                const width = region.right - region.left, height = region.bottom - region.top;
                this.context.putImageData(new ImageData(pixels, width, height), left + region.left, top + region.top);
                this.paintedPixels += width * height;
                this.lastPaint = {paintX:left + region.left, paintY:top + region.top,
                  paintWidth:width, paintHeight:height, decodeMilliseconds:latency};
                this.encoding = codec === 11 ? 'H.264' : 'H.264 AVC444';
              });
            const command = this.rdpVideo.submit(this.take(length));
            this.queueRdpPaint(value => {
              command.paint?.(value);
              if (command.frame !== undefined) this.send(packet(8, view => {
                view.setUint8(0,248); view.setUint32(4,command.frame);
              }));
            }, command.ready);
            this.finishRectangle(command.picture === true);
            return true;
          } else if (encoding === 0x524447 && this.rdpBitmap) {
            if (bytes.length < 16) return false;
            const length = view.getUint32(12);
            if (length > 8 * 1024 * 1024) throw Error('RDP Progressive update exceeds limit');
            if (bytes.length < 16 + length) return false;
            this.take(16);
            const rectangles = globalThis.RelayRdpProgressive.progressiveTiles(this.take(length),width,height);
            for (const rect of rectangles)
              this.paint(new ImageData(new Uint8ClampedArray(rect.rgba.buffer,rect.rgba.byteOffset,rect.rgba.byteLength),rect.width,rect.height),x+rect.left,y+rect.top);
          } else if (encoding === 0x524450 && this.rdpBitmap) {
            if (bytes.length < 16) return false;
            const length = view.getUint32(12);
            if (length > 1024 * 1024) throw Error('RDP bitmap update exceeds limit');
            if (bytes.length < 16 + length) return false;
            this.take(16);
            const payload = this.take(length);
            const rectangles = globalThis.RelayRdpBitmap.bitmapUpdate(payload,this.width,this.height);
            for (const rect of rectangles)
              this.paint(new ImageData(new Uint8ClampedArray(rect.rgba.buffer,rect.rgba.byteOffset,rect.rgba.byteLength),rect.width,rect.height),rect.left,rect.top);
          } else if (encoding === 16) {
            if (!window.RelayZRLE) throw Error('This WebView does not support ZRLE decompression');
            if (bytes.length < 16) return false;
            const length = view.getUint32(12);
            if (length > MAX_FRAME_BYTES) throw Error('ZRLE compressed rectangle exceeds limit');
            if (bytes.length < 16 + length) return false;
            this.take(16); const compressed = this.take(length);
            this.state = 'inflating';
            // The decoder writes directly into one rectangle for one upload.
            this.zrle ??= new window.RelayZRLE((image, x, y) => this.paint(image, x, y), () => {
              if (this.state === 'closed') return;
              this.finishRectangle(); this.feed(new Uint8Array(0));
            }, detail => this.fail(detail));
            this.zrle.decode(compressed, {x, y, width, height});
            return true;
          } else if (encoding === 5) {
            this.take(12);
            this.tile = {x, y, width, height, column: 0, row: 0, background: null, foreground: null};
            this.state = 'hextile';
            return true;
          } else if (encoding === 0) {
            const size = width * height * 4;
            if (bytes.length < 12 + size) return false;
            // Raw pixels are consumed and uploaded synchronously. A view into
            // the receive queue avoids copying every full-screen update again.
            this.offset += 12;
            const pixels = this.queue.subarray(this.offset, this.offset + size);
            this.offset += size;
            for (let index = 3; index < pixels.length; index += 4) pixels[index] = 255;
            this.paint(new ImageData(new Uint8ClampedArray(pixels.buffer, pixels.byteOffset, size), width, height), x, y);
          } else if (encoding === 1) {
            if (bytes.length < 16) return false;
            const sx = view.getUint16(12), sy = view.getUint16(14);
            if (sx + width > this.width || sy + height > this.height) throw Error('Invalid VNC copy rectangle');
            this.take(16);
            this.paint(this.context.getImageData(sx, sy, width, height), x, y);
          } else throw Error('Unsupported VNC encoding: ' + encoding);
        }
        this.finishRectangle();
        return true;
      }
      if (this.state === 'messages') {
        if (!bytes.length) return false;
        if (bytes[0] === 0) {
          if (bytes.length < 4) return false;
          if (this.presentCompleteUpdates && !this.completeRawUpdate(bytes,view)) return false;
          this.rectangles = view.getUint16(2);
          if (this.rectangles) { this.transferStart = Date.now(); this.transferByteStart = this.receivedBytes - this.buffer.length; }
          this.take(4);
          // Let the server prepare the next update while this one is received
          // and decoded. Parsing stays in order, with one update requested ahead.
          if (!this.presentationRequested) this.request(true);
          this.presentationRequested=false;
          if (this.rectangles) this.state = 'rectangles';
        } else if (bytes[0] === 249 && this.clipboardEncoding === 'utf-8') {
          // Relay's private local RDP facade. This is not a VNC extension.
          if (bytes.length < 24) return false;
          const length = view.getUint32(20);
          const helper = globalThis.NicotineClipboardImage;
          if (!helper || !length || length > 65536) throw Error('Invalid clipboard image chunk');
          if (bytes.length < 24 + length) return false;
          this.clipboardImageReceiver ||= new globalThis.RelayClipboardPackets.Receiver();
          const image = this.clipboardImageReceiver.receive(this.take(24 + length));
          if (image && this.clipboardEnabled) this.clipboard?.(image);
        } else if (bytes[0] === 250 && this.clipboardEncoding === 'utf-8') {
          if (bytes.length < 8) return false;
          const offset = view.getUint32(4); this.take(8);
          if (this.outgoingClipboardImage?.sent === offset) {
            if (offset === this.outgoingClipboardImage.pixels.length) {
              this.outgoingClipboardImage = null;
              const next = this.nextClipboard; this.nextClipboard = undefined;
              if (next !== undefined) this.sendClipboard(next);
            } else this.sendClipboardImageChunk();
          }
        } else if (bytes[0] === 2) this.take(1); // Bell
        else if (bytes[0] === 3) {
          if (bytes.length < 8) return false;
          const length = view.getUint32(4);
          if (length > 1048576) throw Error('VNC clipboard exceeds limit');
          if (bytes.length < 8 + length) return false;
          this.take(8);
          // Consume the payload even when this viewer has no clipboard handler.
          // Optional-call arguments are skipped when the callback is absent.
          const text = this.take(length);
          if (this.clipboardEnabled && this.clipboard) {
            let value = '';
            if (this.clipboardEncoding === 'utf-8') value = new TextDecoder('utf-8', {fatal:true}).decode(text);
            else for (let offset = 0; offset < text.length; offset += 8192)
              value += String.fromCharCode(...text.subarray(offset, offset + 8192));
            this.clipboard(value);
          }
        } else throw Error('Unsupported VNC server message: ' + bytes[0]);
        return true;
      }
      return false;
    }
    completeRawUpdate(bytes, view) {
      if (!this.presentationScan) {
        this.presentationScan={offset:4,remaining:view.getUint16(2)};
        // Preserve the existing one-update-ahead pipeline while waiting for
        // this update's remaining wire packets, not for a display timer.
        this.request(true);this.presentationRequested=true;
      }
      const scan=this.presentationScan;
      while (scan.remaining) {
        if (bytes.length<scan.offset+12) return false;
        const width=view.getUint16(scan.offset+4),height=view.getUint16(scan.offset+6);
        const encoding=view.getInt32(scan.offset+8);
        if (encoding!==0 && encoding!==-223) throw Error('Unexpected private RDP encoding');
        const end=scan.offset+12+(encoding===0?width*height*4:0);
        // Large initial desktops remain incremental; small interactive updates
        // can paint in one JS turn using the existing wire buffer alone.
        if (end>4*1024*1024) {this.presentationScan=null;return true;}
        if (bytes.length<end) return false;
        scan.offset=end;scan.remaining--;
      }
      this.presentationScan=null;return true;
    }
    finishRectangle(present = true) {
      if (this.state === 'closed') return;
      this.rectangleCount++;
      if (!--this.rectangles) {
        if (this.transferStart !== null) {
          this.transferBytes += this.receivedBytes - this.buffer.length - this.transferByteStart;
          this.transferMilliseconds += Math.max(1, Date.now() - this.transferStart);
          this.transferStart = null;
        }
        const presented = () => {
          if (!present) return;
          this.frames++;
          if (this.frames === 1 || Date.now() - this.lastSummary >= 5000) {
            this.summary(this.frames === 1 ? 'first-frame' : 'updates'); this.lastSummary = Date.now();
          }
        };
        if (this.rdpVideo) this.queueRdpPaint(presented); else presented();
        this.state = 'messages';
      } else this.state = 'rectangles';
    }
    queueRdpPaint(paint, ready) {
      if (this.state === 'closed') return;
      const queue = this.rdpPaintQueue ??= [];
      if (queue.length >= 4096) throw Error('RDP pending presentation queue exceeds limit');
      const job = {paint, ready:!ready}; queue.push(job);
      if (ready) Promise.resolve(ready).then(value => {
        job.value = value; job.ready = true; this.flushRdpPaint();
      }, error => this.fail(error.message || String(error)));
      this.flushRdpPaint();
    }
    flushRdpPaint() {
      if (this.rdpPainting || this.state === 'closed') return;
      this.rdpPainting = true;
      try {
        while (this.rdpPaintQueue?.[0]?.ready) {
          const job = this.rdpPaintQueue.shift(); job.paint(job.value);
        }
      } catch (error) { this.fail(error.message || String(error)); }
      finally { this.rdpPainting = false; }
    }
    hextileTile() {
      const bytes = this.buffer, tile = this.tile;
      if (!bytes.length) return false;
      const width = Math.min(16, tile.width - tile.column), height = Math.min(16, tile.height - tile.row);
      const flags = bytes[0];
      let offset = 1, count = 0;
      const raw = !!(flags & 1);
      if (raw) offset += width * height * 4;
      else {
        if (flags & ~31 || (flags & 4) && (flags & 16)) throw Error('Invalid Hextile flags');
        if (flags & 2) offset += 4;
        if (flags & 4) offset += 4;
        if (flags & 8) {
          if (bytes.length <= offset) return false;
          count = bytes[offset++]; offset += count * (flags & 16 ? 6 : 2);
        }
      }
      if (bytes.length < offset) return false;
      const data = this.take(offset), pixels = new Uint8ClampedArray(width * height * 4);
      if (raw) {
        pixels.set(data.subarray(1));
        for (let index = 3; index < pixels.length; index += 4) pixels[index] = 255;
        tile.background = tile.foreground = null;
      } else {
        const view = new DataView(data.buffer);
        let cursor = 1;
        const color = () => { const value = view.getUint32(cursor, true) | 0xff000000; cursor += 4; return value; };
        if (flags & 2) tile.background = color();
        if (flags & 4) tile.foreground = color();
        if (tile.background === null) throw Error('Missing Hextile background');
        // All supported platforms use little-endian RGBA pixel storage.
        const packed = new Uint32Array(pixels.buffer); packed.fill(tile.background);
        if (flags & 8) cursor++;
        for (let index = 0; index < count; index++) {
          const foreground = flags & 16 ? color() : tile.foreground;
          if (foreground === null) throw Error('Missing Hextile foreground');
          const position = data[cursor++], size = data[cursor++];
          const x = position >>> 4, y = position & 15, w = (size >>> 4) + 1, h = (size & 15) + 1;
          if (x + w > width || y + h > height) throw Error('Invalid Hextile subrectangle');
          for (let row = y; row < y + h; row++) packed.fill(foreground, row * width + x, row * width + x + w);
        }
        if (flags & 16) tile.foreground = null;
      }
      this.paint(new ImageData(pixels, width, height), tile.x + tile.column, tile.y + tile.row);
      tile.column += 16;
      if (tile.column >= tile.width) { tile.column = 0; tile.row += 16; }
      if (tile.row >= tile.height) { this.tile = null; this.finishRectangle(); }
      return true;
    }
    paint(image, x, y) {
      if (this.rdpVideo && !this.rdpPainting) {
        // Raw input may alias the reusable receive buffer. Retain only this
        // rectangle until earlier video output has painted, never a framebuffer.
        const bytes = image.data.byteLength;
        if ((this.rdpQueuedPixels || 0) + bytes > MAX_FRAME_BYTES) throw Error('RDP pending pixel rectangles exceed limit');
        if (this.rdpPaintQueue?.length) image = new ImageData(new Uint8ClampedArray(image.data), image.width, image.height);
        this.rdpQueuedPixels = (this.rdpQueuedPixels || 0) + bytes;
        this.queueRdpPaint(() => { this.rdpQueuedPixels -= bytes; this.paint(image, x, y); });
        return;
      }
      if (!this.paintSampleLogged) {
        this.paintSampleLogged = true;
        let minimum = 255, maximum = 0;
        const stride = Math.max(1, Math.floor(image.data.length / 4 / 1024)) * 4;
        for (let offset = 0; offset < image.data.length; offset += stride) {
          for (let channel = 0; channel < 3; channel++) {
            minimum = Math.min(minimum, image.data[offset + channel]);
            maximum = Math.max(maximum, image.data[offset + channel]);
          }
        }
        this.log?.({event: 'framebuffer-pixel-sample',
          reason: 'First rectangle source RGB range ' + minimum + '–' + maximum});
      }
      this.context.putImageData(image, x, y);
      this.paintedPixels += image.width * image.height;
      this.lastPaint = {paintX: x, paintY: y, paintWidth: image.width, paintHeight: image.height};
    }
    request(incremental, whileHidden = false) {
      // Retain the last framebuffer while hidden. One already-requested update
      // may finish; no further incremental update is requested until visible.
      if (incremental && this.updateVisible === false && !whileHidden) {
        this.updatePending = true;
        return;
      }
      this.lastUpdateRequest = Date.now();
      this.send(packet(10, data => {
        data.setUint8(0, 3); data.setUint8(1, Number(incremental));
        data.setUint16(6, this.width); data.setUint16(8, this.height);
      }));
    }
    setUpdateVisible(visible) {
      this.updateVisible = visible;
      if (visible && this.updatePending) {
        this.updatePending = false;
        if (this.connected) this.request(true);
      }
    }
    setKeyOverlay(enabled) {
      this.showSentKeys = enabled;
      if (!enabled) { this.keyOverlay?.close(); this.keyOverlay = null; }
    }
    setClipboardEnabled(enabled) {
      this.clipboardEnabled = !!enabled;
      if (!enabled) { this.outgoingClipboardImage = null; this.nextClipboard = undefined; }
    }
    sendClipboardImageChunk() {
      const job = this.outgoingClipboardImage;
      const bytes = globalThis.RelayClipboardPackets.packet(job.image, job.pixels, job.sent);
      job.sent += bytes.length - 24;
      this.send(bytes);
    }
    sendClipboard(text) {
      if (!this.connected || !this.clipboardEnabled) return false;
      if (this.outgoingClipboardImage) { this.nextClipboard = text; return true; }
      if (globalThis.NicotineClipboardImage?.valid(text)) {
        if (!this.connected || !this.clipboardEnabled || this.clipboardEncoding !== 'utf-8') return false;
        this.outgoingClipboardImage = {image:text, pixels:globalThis.NicotineClipboardImage.decode(text), sent:0};
        this.sendClipboardImageChunk();
        return true;
      }
      if (!this.connected || !this.clipboardEnabled || typeof text !== 'string' || text.includes('\0')) return false;
      let bytes;
      if (this.clipboardEncoding === 'utf-8') bytes = new TextEncoder().encode(text);
      else {
        // Standard RFB cut text is ISO-8859-1, not browser windows-1252.
        text = text.replace(/\r\n?/g, '\n');
        if ([...text].some(character => character.codePointAt(0) > 255)) return false;
        bytes = Uint8Array.from(text, character => character.charCodeAt(0));
      }
      if (bytes.length > 1048576 - 64) return false;
      this.send(packet(8 + bytes.length, (view, result) => {
        view.setUint8(0, 6); view.setUint32(4, bytes.length); result.set(bytes, 8);
      }));
      return true;
    }
    key(symbol, down, userInput = true) {
      // Input is independent of the incoming framebuffer parser. In particular,
      // asynchronous ZRLE inflation must not discard key presses or releases.
      if (!this.connected || this.inputBlocked) return;
      if (this.state === 'inflating' || this.state === 'hextile') this.inputDuringDecode++;
      if (userInput) this.recordUserInput();
      this.keyEvents++;
      if (down) this.keys.add(symbol); else this.keys.delete(symbol);
      this.send(packet(8, data => { data.setUint8(0, 4); data.setUint8(1, Number(down)); data.setUint32(4, symbol); }), 'key');
      if (this.showSentKeys && window.RelayKeyOverlay) {
        this.keyOverlay ??= new window.RelayKeyOverlay(() => this.overlayBounds);
        this.keyOverlay.record(symbol, down, this.keys, this.minor === 889);
      }
    }
    recordUserInput() {
      this.lastUserInput = Date.now();
      if (!this.reportedInput || this.lastUserInput - this.reportedInput >= 1000) this.reportUserInput();
    }
    reportUserInput() {
      if (this.lastUserInput && this.reportedInput !== this.lastUserInput) {
        this.reportedInput = this.lastUserInput;
        this.onUserInput?.(this.lastUserInput);
      }
    }
    keepAwakeExpired(now = Date.now()) {
      const activity = Math.max(this.awakeSince || 0, this.lastUserInput || 0);
      const minutes = this.keepAwakeMinutes();
      return minutes > 0 && activity > 0 && now - activity >= minutes * 60000;
    }
    keepAwakeTick() {
      this.reportUserInput();
      const now = Date.now();
      const activity = Math.max(this.awakeSince || 0, this.lastUserInput || 0);
      if (!this.connected || !this.keepAwake?.() || this.buttons || this.keys.size ||
          this.width < 2 || !activity) return;
      if (this.keepAwakeExpired(now)) {
        this.onKeepAwakeExpired?.(now);
        return;
      }
      if (now - Math.max(activity, this.lastNudge) < 60000) return;
      this.lastNudge = now;
      const x = this.x, y = this.y;
      this.pointer(x < this.width - 1 ? x + 1 : x - 1, y, 0, false);
      this.pointer(x, y, 0, false);
      this.log?.({event: 'keep-remote-awake', reason: 'One-pixel idle pointer movement and return'});
    }
    pointer(x, y, buttons = this.buttons, userInput = true) {
      if (!this.connected || this.inputBlocked) return;
      if (this.state === 'inflating' || this.state === 'hextile') this.inputDuringDecode++;
      this.pointerEvents++;
      const previousX = this.x, previousY = this.y;
      this.x = Math.max(0, Math.min(this.width - 1, Math.round(x)));
      this.y = Math.max(0, Math.min(this.height - 1, Math.round(y)));
      if (userInput && (this.x !== previousX || this.y !== previousY || this.buttons !== buttons)) this.recordUserInput();
      const changed = (this.buttons ^ buttons) & 7;
      const rightChanged = changed & 4;
      this.buttons = buttons;
      this.send(packet(6, data => { data.setUint8(0, 5); data.setUint8(1, buttons); data.setUint16(2, this.x); data.setUint16(4, this.y); }), 'pointer');
      if (globalThis.RelayDiagnostics?.enabled) {
        // Record crossings, including button-free motion, without tracing a user's mouse path.
        const edge = this.y < 12 ? 'top' : this.y >= this.height - 12 ? 'bottom'
          : this.x < 12 ? 'left' : this.x >= this.width - 12 ? 'right' : null;
        if (edge && edge !== this.lastLoggedPointerEdge) this.log?.({event:'pointer-edge-input', edge,
          framebufferWidth:this.width, framebufferHeight:this.height,
          reason:`${userInput ? 'Input' : 'Automatic'} at ${this.x},${this.y}, buttons ${buttons}`});
        this.lastLoggedPointerEdge = edge;
      } else this.lastLoggedPointerEdge = null;
      if (changed) this.log?.({event: 'pointer-button-input', reason:
        'buttons ' + buttons + '; remote position ' + this.x + ',' + this.y});
      if (changed && this.showSentKeys && window.RelayKeyOverlay) {
        this.keyOverlay ??= new window.RelayKeyOverlay(() => this.overlayBounds);
        this.keyOverlay.pointer(changed, buttons, this.x, this.y, this.minor === 889);
      }
      if (rightChanged) {
        const superHeld = this.keys.has(0xffeb) || this.keys.has(0xffec);
        this.log?.({event: 'right-button-input', reason: (buttons & 4 ? 'pressed' : 'released') +
          '; Super ' + (superHeld ? 'held' : 'not held') + '; queued for remote'});
      }
    }
    wheel(dx, dy, mode = 0) {
      if (!this.connected) return;
      // RFB represents scrolling as wheel-button presses. Preserve browser
      // distance instead of reducing every event to one tiny remote step.
      const pixelsPerStep = this.wheelPixelsPerStep;
      this.wheelEvents = (this.wheelEvents || 0) + 1;
      this.wheelSteps ??= 0;
      this.wheelRemainder ??= {x: 0, y: 0};
      for (const [axis, delta, negative, positive] of [['y', dy, 8, 16], ['x', dx, 32, 64]]) {
        if (!Number.isFinite(delta) || !delta) continue;
        const page = axis === 'x' ? (this.canvas.clientWidth || this.width)
          : (this.canvas.clientHeight || this.height);
        const unit = mode === 1 ? 20 : mode === 2 ? page : 1;
        const distance = this.wheelRemainder[axis] + delta * unit;
        const steps = Math.trunc(distance / pixelsPerStep);
        this.wheelRemainder[axis] = distance % pixelsPerStep;
        const button = steps < 0 ? negative : positive;
        this.wheelSteps += Math.min(512, Math.abs(steps));
        // Bound work for a single extreme event, without retaining a backlog.
        for (let index = 0; index < Math.min(512, Math.abs(steps)); index++) {
          const held = this.buttons;
          this.pointer(this.x, this.y, held | button);
          this.pointer(this.x, this.y, held);
        }
      }
      if (Date.now() - (this.lastWheelLog || 0) >= 1000) {
        this.lastWheelLog = Date.now();
        this.log?.({event: 'wheel-input', reason: 'mode ' + mode + '; delta ' + dx + ',' + dy +
          '; ' + pixelsPerStep + ' pixels/step; ' + this.wheelEvents + ' events, ' + this.wheelSteps + ' steps since last summary'});
        this.wheelEvents = this.wheelSteps = 0;
      }
    }
    releaseKeys() {
      for (const key of [...this.keys]) this.key(key, false, false);
    }
    release() {
      this.releaseKeys();
      // A pointer packet also moves the cursor. On viewer entry the cached
      // position can be (0, 0) or an edge from the previous visit.
      if (this.buttons) this.pointer(this.x, this.y, 0, false);
    }
    close() {
      this.reportUserInput();
      if (this.updateTimer !== undefined) clearTimeout(this.updateTimer);
      this.updateTimer = undefined;
      this.updatePending = false;
      if (typeof clearInterval === 'function') clearInterval(this.statisticsTimer);
      this.playback?.close();
      this.zrle?.close(); this.rdpVideo?.close(); this.rdpPaintQueue = [];
      this.release(); this.keyOverlay?.close();
      this.connected = false; this.password = ''; this.state = 'closed';
      this.queue = new Uint8Array(0); this.offset = this.end = 0;
    }
  }
  window.RelayRFB = RFB;
})();
