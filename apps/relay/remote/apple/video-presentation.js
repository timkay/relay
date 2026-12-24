// Present decoded pictures through the selected browser's video compositor.
// No extra pixel framebuffer or application frame queue.
(() => {
  function gtkVideoWorker() {
    let writer;
    try {
      const generator = new VideoTrackGenerator();
      writer = generator.writable.getWriter();
      self.postMessage({track: generator.track}, [generator.track]);
    } catch (error) { self.postMessage({error: error.message}); return; }
    self.onmessage = async event => {
      const frame = event.data.frame;
      try { await writer.write(frame); self.postMessage({written: true}); }
      catch (error) { self.postMessage({error: error.message}); }
      finally { frame.close(); }
    };
  }
  class VideoPresentation {
    static create(remote) {
      const viewer = remote.encodingChoice?.viewer === 'qt' ? 'Qt' : window.chrome?.webview ? 'WebView2' : 'WebKit';
      if (viewer === 'WebKit') {
        if (!remote.gtkAcceleratedRendering || typeof Worker !== 'function') return null;
      } else if (typeof MediaStreamTrackGenerator !== 'function') return null;
      try { return new VideoPresentation(remote, viewer); }
      catch (error) {
        remote.log?.({event: 'apple-video-presentation', reason: 'Canvas fallback: ' + error.message});
        return null;
      }
    }
    constructor(remote, viewer) {
      this.remote = remote;
      this.element = document.createElement('video');
      this.element.muted = true; this.element.autoplay = true; this.element.playsInline = true;
      this.element.setAttribute('aria-hidden', 'true');
      this.element.onloadeddata = () => { this.ready = true; this.sync(); };
      this.element.onerror = () => this.fail('Video element could not present decoded pictures');
      remote.canvas.after(this.element);
      this.observer = new MutationObserver(() => this.sync());
      this.observer.observe(remote.canvas, {attributes: true, attributeFilter: ['style']});
      this.sync();
      remote.presentationSource = this.element;
      this.displayPending = new Map();
      this.displayTiming = {frames: 0, total: 0, maximum: 0, backwards: 0};
      this.displayReportTime = performance.now();
      this.setPerformanceLogging(globalThis.RelayDiagnostics?.enabled ?? true);
      if (viewer !== 'WebKit') {
        this.track = new MediaStreamTrackGenerator({kind: 'video'});
        this.writer = this.track.writable.getWriter();
        this.attachTrack(this.track);
      } else {
        this.workerURL = URL.createObjectURL(new Blob(['(' + gtkVideoWorker.toString() + ')();'], {type: 'text/javascript'}));
        this.worker = new Worker(this.workerURL);
        this.worker.onmessage = event => {
          if (this.closed) return;
          if (event.data.error) { this.fail(event.data.error); return; }
          if (event.data.track) {
            clearTimeout(this.startupTimer);
            URL.revokeObjectURL(this.workerURL); this.workerURL = null;
            this.track = event.data.track;
            this.attachTrack(this.track);
          }
          if (event.data.written) this.busy = false;
        };
        this.worker.onerror = event => this.fail(event.message || 'GTK video worker failed');
        this.startupTimer = setTimeout(() => this.fail('GTK video worker startup timed out'), 3000);
      }
      remote.log?.({event: 'apple-video-presentation', reason: viewer + ' direct video compositor; no Canvas2D picture rasterization'});
    }
    attachTrack(track) {
      this.element.srcObject = new MediaStream([track]);
      this.element.play().catch(error => this.fail(error.message));
    }
    sync() {
      this.element.style.cssText = this.remote.canvas.style.cssText;
      Object.assign(this.element.style, {position: 'absolute', pointerEvents: 'none',
        objectFit: 'fill', zIndex: '1', opacity: this.ready ? '1' : '0'});
    }
    setPerformanceLogging(enabled) {
      if (this.displayLogging === enabled) return;
      this.displayLogging = enabled;
      if (this.displayCallback !== undefined) this.element.cancelVideoFrameCallback?.(this.displayCallback);
      this.displayCallback = undefined;
      this.displayPending.clear();
      this.displayTiming = {frames: 0, total: 0, maximum: 0, backwards: 0};
      this.lastDisplayed = undefined;
      if (enabled && !this.closed) { this.displayReportTime = performance.now(); this.observeDisplay(); }
    }
    observeDisplay() {
      if (typeof this.element.requestVideoFrameCallback !== 'function') return;
      this.displayCallback = this.element.requestVideoFrameCallback((now, metadata) => {
        this.displayCallback = undefined;
        if (this.closed || !this.displayLogging) return;
        const timestamp = Math.round(metadata.mediaTime * 1000000);
        const timing = this.displayTiming;
        if (this.lastDisplayed !== undefined && timestamp < this.lastDisplayed) timing.backwards++;
        this.lastDisplayed = timestamp;
        const submitted = this.displayPending.get(timestamp);
        if (submitted !== undefined) {
          // Qt can report a pre-pause display time on the first resumed
          // picture. Use the observed callback time when that happens.
          const displayed = metadata.expectedDisplayTime >= submitted ? metadata.expectedDisplayTime : performance.now();
          this.onDisplay?.(timestamp, displayed);
          const delay = displayed - submitted;
          timing.frames++; timing.total += delay; timing.maximum = Math.max(timing.maximum, delay);
        }
        for (const pending of this.displayPending.keys()) {
          if (pending <= timestamp) this.displayPending.delete(pending);
        }
        if (now - this.displayReportTime >= 5000) {
          this.remote.log?.({event: 'apple-video-display-timing', reason: JSON.stringify({
            frames: timing.frames, averageMs: timing.frames ? timing.total / timing.frames : null,
            maximumMs: timing.maximum, backwards: timing.backwards,
            pending: this.displayPending.size})});
          this.displayTiming = {frames: 0, total: 0, maximum: 0, backwards: 0};
          this.displayReportTime = now;
        }
        this.observeDisplay();
      });
    }
    rest() {
      // Chromium keeps compositing an unchanged live track. Pause only the
      // local element, retaining its last picture and all decoder references.
      if (this.writer && this.ready && !this.closed && !this.busy && !this.element.paused)
        this.element.pause();
    }
    resume() {
      if (this.writer && !this.closed && this.element.paused)
        this.element.play().catch(error => this.fail(error.message));
    }
    write(frame) {
      if (this.closed) return false;
      // Never pile up decoded pictures behind a busy writer. The caller closes
      // skipped outputs; the decoder has already consumed their references.
      if (this.busy || !this.track) return false;
      this.resume();
      const size = frame.displayWidth + 'x' + frame.displayHeight;
      if (frame.displayWidth && frame.displayHeight && size !== this.reportedSize && this.element.requestVideoFrameCallback) {
        this.reportedSize = size;
        if (this.sizeCallback !== undefined) this.element.cancelVideoFrameCallback(this.sizeCallback);
        const submittedWidth = frame.displayWidth, submittedHeight = frame.displayHeight;
        this.sizeCallback = this.element.requestVideoFrameCallback((_now, metadata) => {
          this.sizeCallback = undefined;
          if (this.closed) return;
          this.remote.log?.({event:'apple-video-size-presented', width:metadata.width, height:metadata.height,
            reason:JSON.stringify({submittedWidth,submittedHeight,videoWidth:this.element.videoWidth,
              videoHeight:this.element.videoHeight,readyState:this.element.readyState,
              visibility:this.element.style.visibility,opacity:this.element.style.opacity})});
        });
      }
      const picture = frame.clone(); // Share native frame storage; do not copy pixels.
      // Keep bounded timestamps only. Decoder timing cannot reveal delay or
      // reordered pictures introduced by the browser's video compositor.
      if (this.displayLogging) {
        if (this.displayPending.size >= 64) this.displayPending.delete(this.displayPending.keys().next().value);
        this.displayPending.set(frame.timestamp, performance.now());
      }
      this.busy = true;
      if (this.worker) {
        try { this.worker.postMessage({frame: picture}, [picture]); }
        catch (error) { picture.close(); this.fail(error.message); return false; }
        return true;
      }
      this.writer.write(picture).catch(error => this.fail(error.message)).finally(() => {
        picture.close(); this.busy = false;
      });
      return true;
    }
    fail(reason) {
      if (this.closed) return;
      this.remote.log?.({event: 'apple-video-presentation', reason: 'Canvas fallback: ' + reason});
      this.close();
    }
    close() {
      if (this.closed) return;
      this.closed = true;
      clearTimeout(this.startupTimer);
      this.worker?.terminate();
      if (this.workerURL) URL.revokeObjectURL(this.workerURL);
      this.observer.disconnect();
      if (this.displayCallback !== undefined) this.element.cancelVideoFrameCallback?.(this.displayCallback);
      this.displayPending.clear();
      if (this.sizeCallback !== undefined) this.element.cancelVideoFrameCallback?.(this.sizeCallback);
      this.element.pause(); this.element.srcObject = null; this.element.remove();
      this.track?.stop();
      this.writer?.abort().catch(() => {});
      if (this.remote.presentationSource === this.element) this.remote.presentationSource = null;
    }
  }
  window.RelayApple.VideoPresentation = VideoPresentation;
})();
