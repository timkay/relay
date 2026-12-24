import { QtWebViewAdapter } from '../../../js/nicotine/webview-qt.js';
import { File } from '../../../js/nicotine/file.js';

// Probe the actual launcher and imports, not a distro's package database. The
// hidden view never connects to a remote, takes focus, or changes the GTK renderer.
export class QtAvailability extends QtWebViewAdapter {
  constructor(app) {
    super();
    this.app = app;
    this.option = {id: 'H.264:qt', encoding: 'H.264', viewer: 'qt',
      implementation: 'ffmpeg', hardwareAcceleration: 'prefer-software',
      description: 'Qt WebEngine / Chromium; software-preferred H.264 decoding and GPU presentation',
      available: false, unavailableReason: 'Checking installed Qt 6 launcher and WebEngine modules…'};
    this.program = this.findProgram(app);
    if (!this.program) { this.finish('Qt 6 QML launcher is not installed'); return; }
    if (!app.environment('DISPLAY')) { this.finish('Qt remote windows require X11 or XWayland'); return; }
    try {
      const source = File.fromModule(import.meta, './qt-availability.qml').text();
      const url = 'data:text/plain;charset=utf-8,' + encodeURIComponent(source);
      this.pid = this.spawnView(app, this.program, url, {platform: 'xcb', quiet: true});
      this.deadline = Date.now() + 5000;
      this.pending = true;
    } catch (_) { this.finish('Qt 6 WebEngine could not be started'); }
  }
  finish(reason = '') {
    this.pending = false;
    this.option.available = !reason;
    this.option.unavailableReason = reason;
  }
  tick(now) {
    if (!this.pid) return false;
    const status = new Int32Array(1);
    if (this.app.libc.waitpid(this.pid, status.buffer, 1) === this.pid) {
      Native.library('libglib-2.0.so.0').void.g_spawn_close_pid(this.pid);
      this.pid = 0;
      if (this.pending) this.finish(status[0] === 42 << 8 ? '' : 'Qt 6 WebEngine modules or platform plugins are missing or unusable');
      return true;
    }
    if (this.pending && now >= this.deadline) {
      this.app.libc.kill(this.pid, 9);
      this.finish('Qt 6 WebEngine startup timed out');
      return true;
    }
    return false;
  }
  close() {
    if (this.pid) {
      this.app.libc.kill(this.pid, 9);
      this.app.libc.waitpid(this.pid, new Int32Array(1).buffer, 0);
      Native.library('libglib-2.0.so.0').void.g_spawn_close_pid(this.pid);
      this.pid = 0;
    }
  }
}
