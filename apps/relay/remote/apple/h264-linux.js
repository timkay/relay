import { videoDecoders, setDecoderRanks } from '../../../../js/nicotine/media/gstreamer-linux.js';

// Each remote WebView owns a WebKit context/process. Select an installed
// GStreamer factory in that child's environment before it launches. Video
// still decodes inside WebKit; no raw pictures pass through QuickJS.
export class H264Decoders {
  constructor() {
    this.queue = [];
    this.factories = videoDecoders('video/x-h264',
      'video/x-h264, profile=(string)high, stream-format=(string)byte-stream, alignment=(string)au, width=(int)3840, height=(int)2160')
      .filter(factory => factory.name.length <= 80);
  }
  options(saved = []) {
    const priority = factory => {
      // WebKitGTK does not identify WebCodecs input as live. NVIDIA currently
      // buffers sparse pictures; keep its real hardware path as a later choice.
      if (factory.hardware && !/^nvh264/.test(factory.name)) return 0;
      if (factory.name === 'avdec_h264') return 1;
      if (factory.name === 'openh264dec') return 2;
      return 3;
    };
    const factories = [...this.factories];
    const known = ['avdec_h264', 'openh264dec', ...saved.filter(value => /^H\.264:gst-[a-zA-Z0-9_-]{1,80}$/.test(value)).map(value => value.slice(10))];
    for (const name of new Set(known)) if (!factories.some(item => item.name === name)) factories.push({name, installed: false});
    return factories.sort((a, b) => priority(a) - priority(b)).map(factory => {
      const implementation = factory.name === 'avdec_h264' ? 'ffmpeg' : factory.name === 'openh264dec' ? 'openh264' : undefined;
      const name = implementation === 'ffmpeg' ? 'FFmpeg' : implementation === 'openh264' ? 'OpenH264' : factory.name;
      const enabled = factory.rank >= 64 || ['avdec_h264', 'openh264dec'].includes(factory.name) || /^nvh264(?:device\d+)?dec$/.test(factory.name);
      const unavailableReason = !factory.installed ? 'Decoder is not installed'
        : !factory.compatible ? 'Decoder does not support the required 4K H.264 profile'
        : !enabled ? 'Decoder is disabled or experimental in GStreamer' : '';
      return {id: 'H.264:gst-' + factory.name, encoding: 'H.264', factory: factory.name, implementation,
        available: !unavailableReason, unavailableReason,
        hardwareAcceleration: factory.hardware ? 'prefer-hardware' : 'prefer-software',
        description: name + ' (' + factory.name + '), GStreamer ' + (factory.installed ? factory.hardware ? 'hardware ' : 'software ' : '') + 'decoder'};
    });
  }
  configure(choice) {
    if (!choice?.factory) return () => {};
    if (!this.factories.some(item => item.name === choice.factory)) throw Error('Selected H.264 decoder is unavailable');
    const ranks = new Map(this.factories.map(item => [item.name, item.name === choice.factory ? 1024 : 0]));
    return setDecoderRanks(ranks).restore;
  }
  rdpChoice() {
    // The default NVIDIA WebKit decoder holds sparse desktop pictures even
    // with optimizeForLatency. Only the installed FFmpeg route has passed the
    // Native RDP sparse/output checks; otherwise keep bitmap/Progressive.
    return this.options().find(choice => choice.factory === 'avdec_h264' && choice.available) ||
      {available:false, description:'Native RDP H.264 requires the installed FFmpeg GStreamer decoder'};
  }
  open(viewer, create) {
    this.queue.push({viewer, create});
    this.next();
  }
  next() {
    if (this.loading) return;
    const entry = this.queue.shift();
    if (!entry) return;
    if (entry.viewer.closed) { this.next(); return; }
    this.loading = entry;
    entry.deadline = Date.now() + 15000;
    try {
      entry.restore = this.configure(entry.viewer.encodingChoice || entry.viewer.rdpVideoChoice);
      entry.create();
    } catch (error) {
      this.loaded(entry.viewer);
      entry.viewer.handleMessage(JSON.stringify({action: 'viewer-error', detail: error.message}));
    }
  }
  loaded(viewer) {
    if (this.loading?.viewer !== viewer) return;
    this.loading.restore?.();
    this.loading = null;
    // Do not reenter native window creation from a WebKit message callback.
    // The regular application poll starts the next queued viewer.
  }
  tick(now) {
    if (this.loading && (this.loading.viewer.closed || now > this.loading.deadline)) {
      const viewer = this.loading.viewer;
      // Destroy a stalled WebView before restoring its inherited environment.
      viewer.dispose?.();
      this.loaded(viewer);
      if (!viewer.closed) viewer.handleMessage(JSON.stringify({action: 'viewer-error', detail: 'Remote WebView startup timed out', retryable: true}));
    }
    this.next();
  }
  close() {
    this.queue = [];
    if (this.loading) this.loaded(this.loading.viewer);
  }
}

// Standalone recorded-video replay has a single WebView and no launch queue.
export function configureH264Decoder() {
  const decoders = new H264Decoders(), choice = decoders.options().find(item => item.available);
  decoders.configure(choice);
  return choice;
}
