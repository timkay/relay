// Browser end of the private UDP-to-WebSocket bridge. There is one binary
// message per audio datagram or short batch of length-prefixed video datagrams.
(() => {
  const Apple = window.RelayApple;
  class DatagramSocket {
    constructor(url, receive, failed, {video = false, timing} = {}) {
      this.socket = new WebSocket(url); this.socket.binaryType = 'arraybuffer';
      this.acknowledgements = new Apple.Acknowledgements(this.socket);
      this.concurrency = video ? 8 : 1; this.timing = timing;
      this.bytes = 0; this.completedBytes = 0; this.queue = []; this.active = 0;
      this.queuedBytes = 0; this.maxQueuedBytes = 0; this.maxQueuedPackets = 0;
      this.ready = new Promise((resolve, reject) => {
        this.timer = setTimeout(() => { reject(Error('Media socket timed out')); failed('Media socket timed out', true); }, 5000);
        this.socket.onopen = () => { clearTimeout(this.timer); resolve(); };
        this.socket.onerror = () => { reject(Error('Media socket failed')); if (!this.closed) failed('Media socket failed', true); };
        this.socket.onclose = () => { reject(Error('Media socket closed')); if (!this.closed) failed('Media socket closed', true); };
      });
      this.socket.onmessage = event => {
        if (!(event.data instanceof ArrayBuffer)) { failed('Invalid media bridge message'); return; }
        this.bytes += event.data.byteLength;
        this.timing?.gap('rtpBrowserArrivalGap');
        // The bridge bounds outstanding bytes. A packet-count cap here loses
        // fragments of large pictures even while that byte budget has room.
        const arrived = performance.now();
        if (video) {
          const view = new DataView(event.data);
          for (let offset = 0; offset < view.byteLength;) {
            if (offset + 2 > view.byteLength) { failed('Truncated video packet length'); return; }
            const size = view.getUint16(offset);
            if (!size || offset + 2 + size > view.byteLength) { failed('Invalid video packet length'); return; }
            this.queue.push({bytes:new Uint8Array(event.data, offset + 2, size), credit:size + 2, arrived});
            offset += size + 2;
          }
        } else this.queue.push({bytes:new Uint8Array(event.data), credit:event.data.byteLength, arrived});
        this.queuedBytes += event.data.byteLength;
        this.maxQueuedBytes = Math.max(this.maxQueuedBytes, this.queuedBytes);
        this.maxQueuedPackets = Math.max(this.maxQueuedPackets, this.queue.length);
        this.drain(receive, failed);
      };
    }
    drain(receive, failed) {
      while (!this.closed && this.active < this.concurrency && this.queue.length) {
        const packet = this.queue.shift(); this.active++;
        this.queuedBytes -= packet.credit;
        this.timing?.observe('browserDatagramWait', performance.now() - packet.arrived);
        const started = performance.now();
        Promise.resolve().then(() => receive(packet.bytes)).catch(error => failed(error.message)).finally(() => {
          this.timing?.observe('packetHandlingDuration', performance.now() - started);
          this.active--;
          if (!this.closed) {
            // Return credit for completed work even during a continuous burst.
            // In-flight packets retain their credit until their callbacks finish.
            this.completedBytes += packet.credit;
            this.acknowledgements.update(this.completedBytes);
            this.drain(receive, failed);
          }
        });
      }
    }
    send(bytes) {
      if (this.closed || this.socket.readyState !== WebSocket.OPEN || this.socket.bufferedAmount >= 65536) return false;
      this.socket.send(bytes); return true;
    }
    close() { this.closed = true; clearTimeout(this.timer); this.acknowledgements.close(); this.queue = []; this.socket.close(); }
  }
  class VideoSession {
    constructor(rfb, config, url, options = {}) {
      this.rfb = rfb; this.url = url; this.started = performance.now();
      this.displayRequestGeneration = rfb.displayRequestGeneration;
      this.encoding = config.codec.startsWith('avc1.') ? 'H.264' : 'HEVC';
      this.receivedBytes = this.frames = this.authenticatedPackets = this.rejectedPackets = 0;
      this.reception = {
        audio: {datagrams:0, bytes:0, reports:0, rejectedReports:0},
        video: {datagrams:0, bytes:0, reports:0, rejectedReports:0},
      };
      this.senderReports = new Map();
      this.keyframesReceived = this.refreshRequestsQueued = 0;
      this.transferBytes = this.transferMilliseconds = 0;
      this.rateTime = performance.now(); this.rateBytes = 0; this.mbps = 0;
      this.rateFrames = 0; this.fps = 0;
      this.lastRecovery = -Infinity; this.timestampBase = null;
      this.lastPresentation = null; this.supersededPictures = 0;
      this.presentationDropped = 0;
      this.visible = rfb.updateVisible !== false;
      // An initial connection paints one ready frame. A hidden media renewal
      // already has a ready desktop and must validate reception without decoding.
      this.paused = options.receptionOnly === true;
      this.transportRecovery = options.transportRecovery === true;
      this.established = false;
      this.presentation = Apple.VideoPresentation.create(rfb);
      if (this.presentation) this.presentation.onDisplay = (timestamp, time) =>
        this.traceRefreshFrame('compositor', timestamp, time);
      this.lastDraw = this.started; this.picturesAtLastDraw = 0;
      this.timing = {count: 0, decode: 0, draw: 0, decodeMax: 0, drawMax: 0};
      if (rfb.videoCapture) this.capture = new Apple.VideoCapture(rfb.videoCapture, this.encoding);
      const Decoder = this.encoding === 'H.264' ? Apple.H264Decoder : Apple.HevcDecoder;
      const Packets = this.encoding === 'H.264' ? Apple.H264Packets : Apple.VideoPackets;
      this.decoder = new Decoder(config, (frame, latency) => this.queueFrame(frame, latency), error => this.fail(error.message),
        reason => this.recover(this.remoteSource, reason), reason => this.rfb.log?.({event: 'apple-video-decoder', reason}),
        () => this.report().catch(error => this.fail(error.message)));
      this.packets = new Packets(picture => this.picture(picture), source => this.recover(source),
        reason => this.rfb.log?.({event: 'apple-video-packets', reason}));
    }
    async start() {
      if (this.rfb.audioURL) {
        this.playback = new Apple.AudioPlayback(this.rfb);
        try { await this.playback.start(); }
        catch (error) { this.playback.fail(error.message); }
      }
      if (this.closed) { this.playback?.close(); return; }
      const offer = await Apple.mediaOffer(this.encoding, this.playback?.ready === true);
      const [receive, receiveControl, send] = await Promise.all([
        Apple.MediaKeys.create(offer.videoReceive), Apple.MediaKeys.create(offer.videoReceive, true), Apple.MediaKeys.create(offer.videoSend, true)]);
      const [audioReceive, audioControl, audioSend, heartbeatKeys] = await Promise.all([
        Apple.MediaKeys.create(offer.audioReceive), Apple.MediaKeys.create(offer.audioReceive, true),
        Apple.MediaKeys.create(offer.audioSend, true), Apple.MediaKeys.create(offer.audioSend)]);
      this.audioReceiver = new Apple.MediaReceiver(audioReceive);
      this.audioControl = new Apple.MediaReceiver(audioControl, true);
      this.audioFeedback = new Apple.MediaFeedback(audioSend, offer.audioSource); this.audioSource = offer.audioSource;
      this.heartbeat = new Apple.MediaHeartbeat(heartbeatKeys, offer.audioSource);
      offer.audioReceive.fill(0); offer.audioSend.fill(0);
      offer.videoReceive.fill(0); offer.videoSend.fill(0);
      if (this.closed) { offer.bytes.fill(0); return; }
      this.receiver = new Apple.MediaReceiver(receive);
      this.control = new Apple.MediaReceiver(receiveControl, true);
      this.feedback = new Apple.MediaFeedback(send, offer.source); this.source = offer.source;
      this.audio = new DatagramSocket(this.url + '/audio', bytes => this.receive(bytes, false), (reason, retryVideo) => this.fail(reason, retryVideo), {timing:this.playback?.timing});
      this.video = new DatagramSocket(this.url + '/video', bytes => this.receive(bytes, true), (reason, retryVideo) => this.fail(reason, retryVideo), {video:true});
      await Promise.all([this.audio.ready, this.video.ready]);
      if (this.closed) { offer.bytes.fill(0); return; }
      // Initiate both UDP flows before asking for media. Waiting for an
      // incoming packet first deadlocks behind a stateful host firewall.
      await this.keepMediaPathsOpen();
      if (this.closed) { offer.bytes.fill(0); return; }
      this.rfb.sendControl(offer.bytes);
      if (!this.rfb.remoteVideoPause) {
        await this.sendHeartbeat();
        if (this.closed) return;
        this.heartbeatTimer = setInterval(() => {
          this.sendHeartbeat().catch(error => this.fail(error.message, true));
        }, 500);
      }
      this.rfb.log?.({event: 'apple-video-offer', encoding: this.encoding,
        audioTransmission: this.playback?.ready ? 'requested-on' : 'requested-off', audioPlayback: this.playback?.ready === true,
        reason: this.encoding + ', one picture per frame; audio playback ' + (this.playback?.ready ? 'ready' : 'unavailable or disabled')});
      this.timer = setInterval(() => {
        if (globalThis.RelayDiagnostics?.enabled !== false) this.rfb.log?.({event: 'apple-video-progress', receivedBytes: this.receivedBytes, frames: this.frames,
          reason: this.authenticatedPackets + ' authenticated packets, ' + this.rejectedPackets + ' rejected; ' +
            this.packets.markers + ' markers, ' + this.packets.pictures + ' pictures, ' + this.packets.gaps + ' gaps, ' +
            this.decoder.submitted + ' submitted, queue ' + this.decoder.decoder.decodeQueueSize +
            ', superseded outputs ' + this.supersededPictures +
            ', busy presentation drops ' + this.presentationDropped +
            ', waiting for keyframe ' + this.decoder.needsKeyframe + ', NAL types ' + [...this.packets.types].join(',') +
            ', RTP types ' + [...this.packets.payloadTypes].join(',') +
            ', source ' + this.remoteSource + ', feedback reports ' + (this.feedbackReports || 0) +
            ', heartbeats ' + (this.sentHeartbeats || 0) + ', incoming RTCP ' + (this.controlPackets || 0) +
            ', packet age ' + Math.round(performance.now() - (this.lastVideoPacket || this.started)) + ' ms' +
            ', queued datagrams ' + this.video.queue.length + ', peak queued datagrams ' + this.video.maxQueuedPackets +
            ', skipped sequences ' + this.packets.skipped + ', late packets ' + this.packets.late +
            ', full reorder window gaps ' + this.packets.fullWindowGaps +
            ', queued bytes ' + this.video.queuedBytes + ', peak queued bytes ' + this.video.maxQueuedBytes +
            ', reception ' + JSON.stringify(this.receptionSummary())});
        const timing = this.timing;
        if (globalThis.RelayDiagnostics?.enabled !== false && timing.count) {
          this.rfb.log?.({event: 'apple-video-timing', encoding: this.encoding,
            reason: timing.count + ' frames; submit-to-output average ' + (timing.decode / timing.count).toFixed(1) +
              ' ms, max ' + timing.decodeMax.toFixed(1) + '; draw call average ' + (timing.draw / timing.count).toFixed(1) +
              ' ms, max ' + timing.drawMax.toFixed(1) + '; includes decoder/callback waiting, excludes display scanout'});
          this.timing = {count: 0, decode: 0, draw: 0, decodeMax: 0, drawMax: 0};
        }
        this.playback?.maintain?.();
        this.maintain();
      }, 1000);
      this.deadline = setTimeout(() => {
        if (!this.established) this.fail(this.paused
          ? 'No fresh ' + this.encoding + ' keyframe received after media renewal'
          : 'No decoded ' + this.encoding + ' picture received');
      }, 12000);
    }
    async receive(bytes, video) {
      if (this.closed) return;
      this.receivedBytes += bytes.length;
      const reception = this.reception[video ? 'video' : 'audio'];
      reception.datagrams++; reception.bytes += bytes.length;
      reception.lastReceived = performance.now();
      const control = bytes.length >= 2 && bytes[1] >= 192 && bytes[1] <= 223;
      if (control) {
        // Audio and video RTCP have separate keys. Keep the existing video
        // feedback path when a Mac sends video reports on its audio socket.
        const packet = video ? await this.control.decode(bytes)
          : await this.audioControl.decode(bytes) || await this.control.decode(bytes);
        if (!this.closed && packet) {
          reception.reports++;
          this.readReport(packet.data, video ? 'video' : 'control');
        } else if (!this.closed) reception.rejectedReports++;
      } else if (!video) {
        const started = performance.now();
        const packet = await this.audioReceiver.decode(bytes);
        this.playback?.timing.observe('srtpDuration', performance.now() - started);
        if (!this.closed && packet?.type === 101) {
          this.audioPackets = (this.audioPackets || 0) + 1;
          this.playback?.receive(packet);
        }
      } else if (video) {
        const packet = await this.receiver.decode(bytes);
        if (!this.closed && packet) {
          this.authenticatedPackets++; this.feedbackReady = true;
          this.lastVideoPacket = performance.now();
          this.recordTransfer(packet, bytes.length);
          this.capture?.receive(packet); this.packets.receive(packet);
        } else this.rejectedPackets++;
      }
    }
    recordTransfer(packet, bytes) {
      const now = performance.now();
      if (this.transfer && (this.transfer.source !== packet.source || this.transfer.timestamp !== packet.timestamp)) {
        this.transferMilliseconds += Math.max(1, this.transfer.last - this.transfer.start);
        this.transfer = null;
      }
      this.transfer ??= {source: packet.source, timestamp: packet.timestamp, start: now, last: now};
      this.transfer.last = now; this.transferBytes += bytes;
    }
    rates() {
      const now = performance.now(), elapsed = now - this.rateTime;
      if (elapsed >= 1000) {
        this.mbps = (this.receivedBytes - this.rateBytes) * 8 / (elapsed * 1000);
        this.fps = (this.frames - this.rateFrames) * 1000 / elapsed;
        this.rateBytes = this.receivedBytes; this.rateFrames = this.frames; this.rateTime = now;
      }
      // End at the last datagram of each RTP picture, excluding time while the
      // desktop is idle. No image buffers or rendering delays are involved.
      const active = this.transferMilliseconds + (this.transfer ? Math.max(1, this.transfer.last - this.transfer.start) : 0);
      return {mbps: this.mbps, fps: this.fps, averageMbps: this.transferBytes * 8 / (Math.max(1, active) * 1000),
        receivedBytes: this.rfb.transportBytes + this.receivedBytes};
    }
    picture({source, timestamp, units}) {
      if (this.closed) return;
      const keyframe = this.decoder.isKeyframe(units);
      if (this.healthProbeStarted !== undefined) {
        this.healthProbeStarted = this.healthProbeSource = undefined;
        this.rfb.log?.({event:'apple-video-health-response',
          reason:'Authenticated complete video picture received; decoding ' + (this.paused ? 'paused' : 'active')});
      }
      if (keyframe) {
        this.keyframesReceived++;
        if (this.packets.idr) this.packets.idr.completePictures++;
      }
      if (keyframe) this.rfb.log?.({event: 'apple-video-intra',
        reason: 'Received ' + this.encoding + ' keyframe; viewer ' + (this.visible ? 'visible' : 'hidden') +
          ', decoding ' + (this.paused ? 'paused' : 'active') +
          ', session age ' + Math.round(performance.now() - this.started) + ' ms'});
      // Stream identity belongs to reception, not decoding. A hidden viewer
      // still has to acknowledge the current source and recover packet loss.
      if (this.remoteSource !== source) {
        this.rfb.log?.({event:'apple-video-source', reason:'Video source ' + this.remoteSource + ' -> ' + source +
          '; viewer ' + (this.visible ? 'visible' : 'hidden')});
        this.refreshTrace = undefined;
        this.remoteSource = source; this.senderReport = undefined;
        this.recoverySource = this.recoveryTimestamp = undefined;
        this.clearPendingFrame();
        this.decoder.reset(); this.timestampBase = timestamp; this.lastPresentation = null;
        if (!keyframe) this.recover(source, 'Video source changed');
      }
      if (this.paused) {
        // Geometry/codec parameter changes may arrive while hidden. Retain
        // those few NAL records without submitting any compressed pictures.
        this.decoder.updateParameters(units);
        if (keyframe && this.recoverySource === source)
          this.recoverySource = this.recoveryTimestamp = undefined;
        if (keyframe && !this.established && this.transportRecovery) {
          this.established = true;
          clearTimeout(this.deadline); this.rfb.videoActive = true;
          this.rfb.log?.({event:'apple-video-media-ready',
            reason:'Media renewal received a fresh keyframe without decoding the hidden desktop'});
        }
        return;
      }
      const delta = (timestamp - this.timestampBase) >>> 0;
      const presentation = Math.round(delta * 1000000 / 90000);
      const trace = this.refreshTrace;
      if (keyframe && trace && trace.timestamp === undefined) {
        trace.timestamp = presentation;
        this.traceRefreshFrame('arrival', presentation);
      }
      if (!this.decoder.decode(units, presentation, keyframe)) return;
      this.latestSubmitted = Math.max(this.latestSubmitted ?? presentation, presentation);
      if (keyframe && this.frames) this.catchUpFrom = presentation;
      if (keyframe && this.recoverySource !== undefined &&
          this.recoveryTimestamp === undefined) {
        this.recoveryTimestamp = presentation;
        // Waiting for the requested keyframe and decoding it are distinct
        // stages. A late keyframe gets a full, bounded decode-completion window.
        this.recoveryStarted = performance.now();
      }
    }
    traceRefreshFrame(stage, timestamp, time = performance.now()) {
      const trace = this.refreshTrace;
      if (!trace || trace.timestamp === undefined || timestamp < trace.timestamp || trace[stage]) return;
      trace[stage] = true;
      this.rfb.log?.({event:'apple-video-refresh-trace', reason:JSON.stringify({
        source:this.remoteSource, request:trace.request, stage, elapsedMs:Math.round(time - trace.start),
        keyframeTimestamp:trace.timestamp, frameTimestamp:timestamp
      })});
      if (stage === 'compositor' || stage === 'canvas-draw') this.refreshTrace = undefined;
    }
    queueFrame(frame, latency) {
      if (this.closed || this.paused) { frame.close(); return; }
      this.traceRefreshFrame('decoder-output', frame.timestamp);
      if (this.catchUpFrom !== undefined && frame.timestamp >= this.catchUpFrom) {
        this.lastCatchUpOutput = performance.now();
        if (this.recoveryTimestamp !== undefined && frame.timestamp >= this.recoveryTimestamp) {
          this.recoverySource = this.recoveryTimestamp = undefined;
        }
      }
      if (this.pendingFrame) {
        this.supersededPictures++;
        if (frame.timestamp < this.pendingFrame.frame.timestamp) { frame.close(); return; }
        this.pendingFrame.frame.close();
      }
      this.pendingFrame = {frame, latency};
      // The video compositor already schedules presentation. Submit a live
      // picture immediately, but keep coalescing outputs while catching up.
      const live = this.presentation?.track && !this.presentation.closed &&
        frame.timestamp === this.latestSubmitted && !this.video?.queue.length;
      if (live || !this.frames || this.rfb.awaitingIdleFrame) this.paintPending();
      else this.schedulePaint();
    }
    schedulePaint() {
      if (this.paintTimer !== undefined) return;
      const paint = () => this.paintPending();
      // Hidden crop publishers may receive no animation callbacks.
      this.paintTimer = setTimeout(paint, 50);
      if (typeof requestAnimationFrame === 'function') this.paintRequest = requestAnimationFrame(paint);
    }
    cancelPaint() {
      clearTimeout(this.paintTimer);
      if (this.paintRequest !== undefined) cancelAnimationFrame(this.paintRequest);
      this.paintTimer = this.paintRequest = undefined;
    }
    clearPendingFrame() {
      this.cancelPaint();
      this.pendingFrame?.frame.close();
      this.pendingFrame = undefined;
      this.catchUpFrom = this.latestSubmitted = undefined;
    }
    paintPending() {
      this.cancelPaint();
      if (!this.pendingFrame) return;
      if (this.catchUpFrom !== undefined) {
        const timestamp = this.pendingFrame.frame.timestamp;
        if (timestamp < this.catchUpFrom) {
          this.pendingFrame.frame.close();
          this.pendingFrame = undefined;
          this.supersededPictures++;
          return;
        }
        // During continuous scrolling even a healthy decoder can stay more
        // than one refresh behind. Keep the newest output and bound the wait
        // from the last draw so another keyframe cannot extend the deadline.
        const behind = this.latestSubmitted - timestamp > 16667 || this.video?.queue.length;
        if (behind && performance.now() - this.lastDraw < 100) {
          this.schedulePaint();
          return;
        }
      }
      if (this.presentation?.busy && !this.presentation.closed) { this.schedulePaint(); return; }
      const {frame, latency} = this.pendingFrame;
      this.pendingFrame = undefined;
      this.draw(frame, latency);
    }
    draw(frame, decodeMilliseconds) {
      try {
        if (this.closed || this.paused) return;
        // Decode every reference picture, but never paint an older output over
        // a newer desktop. Keep only its timestamp, not another pixel buffer.
        if (this.lastPresentation !== null && frame.timestamp < this.lastPresentation) {
          this.supersededPictures++;
          if (this.supersededPictures === 1) {
            this.rfb.log?.({event: 'apple-video-superseded', encoding: this.encoding,
              reason: 'Discarded older decoder output: ' + frame.timestamp + ' us after ' + this.lastPresentation + ' us'});
          }
          return;
        }
        if (frame.displayWidth !== this.rfb.width || frame.displayHeight !== this.rfb.height) {
          // UDP pictures and the encrypted display-layout update can cross.
          if (Date.now() < (this.rfb.displayResizeUntil || 0)) return;
          throw Error('Video picture geometry does not match the remote desktop');
        }
        const started = performance.now();
        if (this.presentation && !this.presentation.closed) {
          if (!this.presentation.write(frame)) { this.presentationDropped++; return; }
        } else this.rfb.context.drawImage(frame, 0, 0);
        this.traceRefreshFrame(this.presentation && !this.presentation.closed ? 'video-submit' : 'canvas-draw', frame.timestamp);
        this.catchUpFrom = undefined;
        this.lastPresentation = frame.timestamp;
        const drawMilliseconds = performance.now() - started;
        if (globalThis.RelayDiagnostics?.enabled !== false && decodeMilliseconds !== undefined) {
          const timing = this.timing;
          timing.count++; timing.decode += decodeMilliseconds; timing.draw += drawMilliseconds;
          timing.decodeMax = Math.max(timing.decodeMax, decodeMilliseconds);
          timing.drawMax = Math.max(timing.drawMax, drawMilliseconds);
        }
        this.rfb.encoding = this.encoding; this.frames++; this.rfb.frames++;
        this.established = true;
        const dimensions = `${frame.codedWidth || frame.displayWidth}x${frame.codedHeight || frame.displayHeight}/${frame.displayWidth}x${frame.displayHeight}`;
        if (this.reportedDimensions !== dimensions) {
          this.reportedDimensions = dimensions;
          this.rfb.log?.({event:'apple-video-dimensions', encoding:this.encoding,
            encodedWidth:frame.codedWidth || frame.displayWidth, encodedHeight:frame.codedHeight || frame.displayHeight,
            width:frame.displayWidth, height:frame.displayHeight});
        }
        this.lastDraw = performance.now(); this.picturesAtLastDraw = this.packets.pictures;
        this.senderRestarted = false;
        if (this.recoveryTimestamp !== undefined && frame.timestamp >= this.recoveryTimestamp) {
          this.recoverySource = this.recoveryTimestamp = undefined;
          this.rfb.log?.({event: 'apple-video-recovered', reason: 'Fresh ' + this.encoding + ' keyframe submitted for presentation'});
        }
        if (this.frames === 1 || this.rfb.awaitingIdleFrame) {
          this.rfb.awaitingIdleFrame = false;
          clearTimeout(this.deadline); this.rfb.videoActive = true;
          this.rfb.log?.({event: 'apple-video-first-frame', encoding: this.encoding, width: frame.displayWidth, height: frame.displayHeight});
          this.rfb.summary('first-frame');
          // Bootstrap one picture even for a hidden viewer. The connection,
          // edge strip and tile preview need that first ready desktop.
          this.setVisible(this.visible);
        }
      } catch (error) { this.fail(error.message); }
      finally { frame.close(); }
    }
    setVisible(visible) {
      if (this.closed) return;
      this.visible = !!visible;
      if (!this.visible && (this.frames || this.established) && !this.paused) {
        this.paused = true;
        this.senderRestarted = false;
        this.refreshTrace = undefined;
        this.recoverySource = this.recoveryTimestamp = undefined;
        this.clearPendingFrame();
        this.decoder.reset();
        this.rfb.setVideoTransmission?.(false);
        this.rfb.log?.({event: 'apple-video-paused', reason: 'Viewer hidden; video decoding paused, audio remains active'});
      } else if (this.visible && this.paused) {
        this.paused = false;
        this.presentation?.resume?.();
        this.lastDraw = performance.now(); this.picturesAtLastDraw = this.packets.pictures;
        // Dependent pictures skipped while hidden cannot seed a decoder. Keep
        // the media/audio session and SRTP rollover state; request an IDR/FIR.
        this.recoverySource = this.recoveryTimestamp = undefined;
        this.recover(this.remoteSource, 'Viewer became visible');
        this.rfb.setVideoTransmission?.(true);
        this.rfb.log?.({event: 'apple-video-resumed', reason: 'Viewer visible; requested a fresh video keyframe'});
      }
    }
    recover(source, reason = 'Missing video packets') {
      if (this.closed || source === undefined || this.remoteSource !== undefined && this.remoteSource !== source) return;
      this.decoder.needsKeyframe = true;
      if (this.recoverySource === undefined) {
        this.recoveryStarted = performance.now();
        this.recoveryEvidence = {trigger:reason, ...this.videoCounters()};
        this.rfb.log?.({event: 'apple-video-recovering', reason});
        // A gap can damage the very keyframe requested for catch-up. Give
        // visible playback one early retry, then use normal maintenance.
        clearTimeout(this.refreshRetry);
        if (this.visible && this.feedbackReady) {
          this.refreshRetry = setTimeout(() => {
            if (this.closed || !this.visible || this.recoverySource !== source ||
                this.recoveryTimestamp !== undefined) return;
            this.report(true).catch(error => this.fail(error.message));
          }, 300);
        }
      }
      this.recoverySource = source; this.recoveryTimestamp = undefined;
      this.report().catch(error => this.fail(error.message));
      this.reportAudio().catch(error => this.playback?.fail(error.message));
    }
    deferHiddenRefresh() {
      // A silent-stream renewal can wake the Mac's virtual display.
      return this.rfb.mediaParked || !this.visible && this.established && !this.rfb.remoteVideoPause &&
        this.rfb.keepAwake?.() && this.rfb.keepAwakeExpired();
    }
    maintain() {
      if (this.closed) return;
      const now = performance.now();
      if (now - this.lastDraw >= 1000 && !this.pendingFrame) this.presentation?.rest?.();
      this.keepMediaPathsOpen().catch(error => this.fail(error.message, true));
      // A static desktop is allowed to be silent. Ask for evidence of liveness
      // only after 30 seconds without authenticated video, never during an
      // intentional Android sender pause or before the first ready picture.
      const senderPaused = this.rfb.remoteVideoPause &&
        (this.rfb.videoTransmission === false || this.paused);
      if (senderPaused || this.deferHiddenRefresh()) this.healthProbeStarted = this.healthProbeSource = undefined;
      else if (this.established && this.remoteSource !== undefined) {
        if (!this.senderRestarted && this.healthProbeStarted === undefined && now - (this.lastVideoPacket ?? this.started) >= 30000) {
          this.healthProbeStarted = now; this.healthProbeSource = this.remoteSource;
          this.rfb.log?.({event:'apple-video-health-probe',
            reason:'No authenticated video for 30 seconds; requesting a keyframe without changing decoder state'});
        } else if (this.healthProbeStarted !== undefined && now - this.healthProbeStarted >= 6000) {
          this.renewMedia('No video response to the health probe'); return;
        }
      }
      // A replacement has its own startup deadline. Give it the full interval
      // even if it receives delta pictures before its first usable keyframe.
      const awaitingRenewal = this.transportRecovery && !this.established;
      if (!awaitingRenewal && !this.paused && this.healthProbeStarted === undefined &&
          this.recoverySource !== undefined && now - this.recoveryStarted >= 6000) {
        this.renewMedia('Video refresh timed out while waiting for a keyframe'); return;
      }
      // Static desktops need no new picture. Only diagnose a decoder stall
      // when complete incoming pictures have advanced beyond the last output.
      if (!this.paused && this.frames && this.packets.pictures > this.picturesAtLastDraw && now - Math.max(this.lastDraw, this.lastCatchUpOutput ?? 0) > 2000 &&
          this.recoverySource === undefined) this.recover(this.remoteSource, 'New video pictures arrived without decoded output');
      this.report().catch(error => this.fail(error.message));
      this.reportAudio().catch(error => this.playback?.fail(error.message));
    }
    videoCounters() {
      return {sessionAgeMs:Math.round(performance.now() - this.started), source:this.remoteSource,
        authenticated:this.authenticatedPackets, rejected:this.rejectedPackets, gaps:this.packets.gaps,
        pictures:this.packets.pictures, keyframes:this.keyframesReceived, submitted:this.decoder.submitted,
        presented:this.frames, refreshRequestsQueued:this.refreshRequestsQueued,
        presentationDrops:this.presentationDropped, superseded:this.supersededPictures};
    }
    logVideoFailure(reason) {
      const now = performance.now();
      this.rfb.log?.({event:'apple-video-failure-snapshot', encoding:this.encoding, reason:JSON.stringify({
        reason, generation:this.rfb.videoRestartGeneration || 0, visible:this.visible, paused:this.paused,
        established:this.established, renewingStream:this.transportRecovery,
        recoveryStart:this.recoverySource === undefined ? undefined : this.recoveryEvidence,
        current:this.videoCounters(), waitingForKeyframe:this.decoder.needsKeyframe,
        keyframeSubmittedForRecovery:this.recoveryTimestamp !== undefined,
        decodeQueue:this.decoder.decoder?.decodeQueueSize,
        lastAuthenticatedVideoMsAgo:this.lastVideoPacket === undefined ? null : Math.round(now - this.lastVideoPacket),
        idr:this.packets.idr, reorderedLate:this.packets.late, skippedSequences:this.packets.skipped,
        reception:this.receptionSummary()})});
    }
    renewMedia(reason) {
      const rfb = this.rfb;
      if (this.closed || this.renewing || rfb.video !== this || rfb.state === 'closed') return;
      if (rfb.remoteVideoPause && (this.paused || rfb.videoTransmission === false)) return;
      // Play 0.1.93 closes the session on a second offer. Its existing
      // pause/resume command can still restart a stuck encoder in place.
      if (rfb.remoteVideoPause && !rfb.remoteMediaRenewal) {
        if (this.senderRestarted) {
          this.fail('No picture after restarting the Android encoder', true);
          return;
        }
        this.logVideoFailure(reason);
        this.senderRestarted = true;
        this.healthProbeStarted = this.healthProbeSource = undefined;
        this.recoverySource = this.recoveryTimestamp = undefined;
        rfb.setVideoTransmission(false);
        rfb.setVideoTransmission(true);
        this.recover(this.remoteSource, 'Restarted Android encoder on the existing session');
        return;
      }
      this.renewing = true;
      this.logVideoFailure(reason);
      this.rfb.log?.({event:'apple-video-health-renewal',
        reason:reason + '; renewing media on the existing control connection'});
      const renewal = rfb.restartVideoForDisplay(undefined, {expected:this, preservePaused:true, transportRecovery:true});
      const generation = rfb.videoRestartGeneration;
      renewal.catch(error => {
        if (rfb.state === 'closed' || rfb.videoRestartGeneration !== generation) return;
        if (rfb.video && !rfb.video.closed) rfb.video.fail(error.message, true);
        else if (rfb.connected) rfb.videoFallback?.(error.message, true, this.encoding);
      });
    }
    async sendHeartbeat() {
      if (this.closed || this.heartbeatSending) return;
      this.heartbeatSending = true;
      try {
        const packet = await this.heartbeat.encode();
        if (!this.closed && !this.audio.send(packet)) throw Error('Cannot send Apple media heartbeat');
        if (!this.closed) this.sentHeartbeats = (this.sentHeartbeats || 0) + 1;
      } finally { this.heartbeatSending = false; }
    }
    async keepMediaPathsOpen() {
      if (this.closed || !this.audio || !this.video || this.openingMediaPaths) return;
      const now = performance.now();
      if (this.lastMediaPathReport !== undefined && now - this.lastMediaPathReport < 10000) return;
      this.openingMediaPaths = true;
      try {
        // Empty, authenticated receiver reports also keep an idle desktop's
        // UDP mappings alive. Use each stream's own SSRC, keys and counter.
        for (const [socket, feedback, source] of [[this.audio, this.audioFeedback, this.audioSource],
          [this.video, this.feedback, this.source]]) {
          const report = Apple.join(new Uint8Array([128, 201, 0, 1]), Apple.number(source, 4));
          const encrypted = await feedback.encode(report);
          if (this.closed) return;
          if (!socket.send(encrypted)) throw Error('Cannot send Apple media receiver report');
        }
        this.lastMediaPathReport = now;
      } finally { this.openingMediaPaths = false; }
    }
    readReport(bytes, channel) {
      this.controlPackets = (this.controlPackets || 0) + 1;
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
      for (let offset = 0; offset + 4 <= bytes.length;) {
        const length = (view.getUint16(offset + 2) + 1) * 4;
        if (length < 4 || offset + length > bytes.length) return;
        if (bytes[offset + 1] === 200 && length >= 28) {
          const source = view.getUint32(offset + 4), time = performance.now();
          if (source === this.remoteSource)
            this.senderReport = {middle:view.getUint32(offset + 10), time};
          // Sender packet counters distinguish an idle encoder from packets
          // lost before our receiver. Retain only bounded metadata, no media.
          const key = channel + ':' + source;
          this.senderReports.delete(key);
          this.senderReports.set(key, {channel, source, time,
            timestamp:view.getUint32(offset + 16), packets:view.getUint32(offset + 20),
            bytes:view.getUint32(offset + 24)});
          if (this.senderReports.size > 8) this.senderReports.delete(this.senderReports.keys().next().value);
        }
        if (bytes[offset + 1] === 203) {
          const count = bytes[offset] & 31;
          if (4 + count * 4 > length) return;
          const sources = [];
          for (let index = 0; index < count; index++) sources.push(view.getUint32(offset + 4 + index * 4));
          this.rfb.log?.({event:'apple-media-source-ended',
            reason:'Authenticated RTCP BYE on ' + channel + ': sources ' + sources.join(',') +
              '; current video source ' + this.remoteSource + '; viewer ' + (this.visible ? 'visible' : 'hidden')});
        }
        offset += length;
      }
    }
    receptionSummary() {
      const now = performance.now(), result = {};
      for (const [channel, reception] of Object.entries(this.reception)) {
        const {lastReceived, ...counts} = reception;
        result[channel] = {...counts, ageMs:lastReceived === undefined ? null : Math.round(now - lastReceived)};
      }
      result.senders = [...this.senderReports.values()].map(({time, ...report}) =>
        ({...report, ageMs:Math.round(now - time)}));
      return result;
    }
    async reportAudio() {
      if (this.closed || this.audioReporting || !this.audioPackets) return;
      this.audioReporting = true;
      try {
        const report = Apple.join(new Uint8Array([128, 201, 0, 1]), Apple.number(this.audioSource, 4));
        const encrypted = await this.audioFeedback.encode(report);
        if (!this.closed) this.audio.send(encrypted);
      } finally { this.audioReporting = false; }
    }
    async report(earlyRetry = false) {
      if (this.closed || this.reporting || !this.feedbackReady) return;
      this.reporting = true;
      try {
        const {join, number} = Apple;
        const now = performance.now();
        const interval = earlyRetry ? 250 : 1000;
        const lostSource = now - this.lastRecovery >= interval && !this.deferHiddenRefresh() &&
          this.recoveryTimestamp === undefined ? (this.recoverySource ?? this.healthProbeSource ??
            (this.decoder.catchUpRequested ? this.remoteSource : undefined)) : undefined;
        let report = join(new Uint8Array([128, 201, 0, 1]), number(this.source, 4));
        const received = this.receiver.sources.get(this.remoteSource);
        if (received) {
          const middle = this.senderReport?.middle || 0;
          const delay = this.senderReport ? Math.floor((now - this.senderReport.time) * 65.536) : 0;
          report = join(new Uint8Array([129, 201, 0, 7]), number(this.source, 4), number(this.remoteSource, 4),
            number(0, 4), number(Number(received.highest & 0xffffffffn), 4), number(0, 4), number(middle, 4), number(delay, 4));
        }
        if (!this.lastSenderReport || now - this.lastSenderReport >= 5000) {
          // AVConference also expects sender liveness, even though this viewer
          // sends no audio/video. Report zero sent packets with current NTP.
          const time = Date.now() / 1000, seconds = Math.floor(time);
          report = join(new Uint8Array([128, 200, 0, 6]), number(this.source, 4), number(seconds + 2208988800, 4),
            number(Math.floor((time - seconds) * 4294967296), 4), number(Math.floor(time * 90000) >>> 0, 4),
            number(0, 4), number(0, 4), report);
          this.lastSenderReport = now;
        }
        if (lostSource !== undefined) {
          // Apple responds to the legacy FIR used by Screen Sharing.app even
          // when it ignores a standards-based picture-loss indication.
          report = join(report, new Uint8Array([129, 206, 0, 2]), number(this.source, 4), number(lostSource, 4),
            new Uint8Array([132, 206, 0, 4]), number(this.source, 4), number(0, 4), number(lostSource, 4),
            new Uint8Array([(this.firSequence = (this.firSequence || 0) + 1) & 255, 0, 0, 0]),
            new Uint8Array([128, 192, 0, 1]), number(lostSource, 4));
        }
        const encrypted = await this.feedback.encode(report);
        if (!this.closed && this.audio.send(encrypted)) {
          this.feedbackReports = (this.feedbackReports || 0) + 1;
          if (lostSource !== undefined) {
            this.lastRecovery = now;
            this.refreshRequestsQueued++;
            if (this.visible && (!this.refreshTrace || this.refreshTrace.timestamp !== undefined)) {
              this.refreshTrace = {request:this.refreshRequestsQueued, start:performance.now()};
              this.rfb.log?.({event:'apple-video-refresh-trace', reason:JSON.stringify({
                source:lostSource, request:this.refreshRequestsQueued, stage:'request', elapsedMs:0})});
            }
            this.rfb.log?.({event: 'apple-video-refresh-request', reason: 'Requested fresh keyframe from source ' + lostSource});
          }
        }
      } finally { this.reporting = false; }
    }
    fail(reason, retryVideo = false) {
      if (this.closed || this.rfb.video && this.rfb.video !== this) return;
      this.logVideoFailure(reason);
      retryVideo ||= this.transportRecovery && !this.established;
      // A lost socket says nothing about codec support. Preserve video for the
      // normal reconnect; reserve framebuffer fallback for media/decode failure.
      this.rfb.log?.({event: retryVideo ? 'apple-video-reconnect' : 'apple-video-fallback', reason});
      this.close(); this.rfb.videoActive = false;
      if (this.rfb.connected) this.rfb.videoFallback?.(reason, retryVideo, this.encoding);
    }
    close() {
      if (this.closed) return;
      clearInterval(this.heartbeatTimer);
      clearTimeout(this.refreshRetry);
      this.capture?.finish();
      this.closed = true; clearInterval(this.timer); clearTimeout(this.deadline);
      this.clearPendingFrame();
      this.playback?.close();
      this.audio?.close(); this.video?.close(); this.packets.close(); this.decoder.close();
      this.presentation?.close();
    }
  }
  Apple.VideoSession = VideoSession;
})();
