// Developer entry point: replay an explicitly captured video sample locally.
// It opens no sockets and never reads Relay's saved credentials.
import { WebViewWindow } from '../../js/nicotine/webview-window.js';
import { File } from '../../js/nicotine/file.js';
import { Storage } from '../../js/nicotine/storage.js';
import { utf8 } from '../../js/nicotine/text.js';
import { Adapter } from './windows/desktop.js';

class VideoReplay extends WebViewWindow {
  constructor() {
    super({adapter: new Adapter(), id: 'relay-video-replay', identifier: 'com.thingcontrol.relay-video-replay',
      title: 'Relay video replay', url: 'https://relay-replay.nicotine.invalid/', page: () => {},
      documentHTML: '', decorated: true, reload: false, profile: true});
  }
  get argumentDefinitions() {
    return {...super.argumentDefinitions,
      'close-after-replay': {help: 'Close after reporting the replay result'},
      snapshot: {value: 'PNG path', help: 'Save the final replay image locally'},
    };
  }
  run() {
    const path = this.operands[0];
    if (!path) throw Error('Supply the path to a video capture');
    const capture = JSON.parse(utf8(File.open(path).bytes(32 * 1024 * 1024)));
    if (!['relay-hevc-rtp-1', 'relay-video-rtp-1'].includes(capture.format) ||
        !Array.isArray(capture.packets) || capture.packets.length > 32768 ||
        capture.format === 'relay-video-rtp-1' && capture.codec !== 'H.264') {
      throw Error('Invalid video capture');
    }
    capture.snapshot = !!this.options.snapshot;
    const data = JSON.stringify(capture).replaceAll('<', '\\u003c');
    const sources = ['wire.js', 'video-decoder.js', 'hevc.js', 'h264-syntax.js', 'h264-references.js', 'h264-low-delay.js', 'h264.js', 'video-packets.js', 'h264-packets.js', 'replay.js']
      .map(name => new File('./remote/apple/' + name).text()).join('\n');
    this.documentHTML = '<!doctype html><meta charset="utf-8"><style>' +
      'body{margin:12px;background:#222;color:#eee;font:14px sans-serif}canvas{max-width:100%;height:auto}pre{white-space:pre-wrap}</style>' +
      '<canvas id="desktop"></canvas><pre id="status">Replaying captured video…</pre>' +
      '<script type="application/json" id="capture">' + data + '</script><script>' + sources + '</script>';
    this.prepare(); this.adapter.runWebView(this);
  }
  handleMessage(text) {
    const message = JSON.parse(text);
    if (message.action === 'replay-ready') {
      // Native adapter initialization selects the decoder before the page loads.
      this.evaluate('window.startReplay(' + JSON.stringify(this.adapter.h264Preference || {}) + ')');
    } else if (message.action === 'replay-log') console.log(message.detail);
    else if (message.action === 'replay-snapshot' && this.options.snapshot) {
      if (!Array.isArray(message.bytes) || message.bytes.length > 16 * 1024 * 1024 ||
          !message.bytes.every(byte => Number.isInteger(byte) && byte >= 0 && byte <= 255)) throw Error('Invalid replay snapshot');
      new Storage().write(this.options.snapshot, Uint8Array.from(message.bytes).buffer);
      console.log('Saved replay snapshot: ' + this.options.snapshot);
    }
    else if (message.action === 'replay-finished' && this.options['close-after-replay']) this.quit();
    else super.handleMessage(text);
  }
}
new VideoReplay().start();
