import { File } from '../../../js/nicotine/file.js';
import { base64 } from '../../../js/base64.js';

// Read this user's desktop preferences, never a captured screenshot.
export class LocalDesktop {
  constructor(app) {
    this.app = app;
    if (nicotine.platform === 'windows') this.name = app.environment('COMPUTERNAME') || 'Local computer';
    else {
      const bytes = new Uint8Array(256);
      this.name = app.libc.gethostname(bytes.buffer, 256n) === 0
        ? String.fromCharCode(...bytes.subarray(0, bytes.indexOf(0))) : 'Local computer';
    }
  }
  poll() {
    if (Date.now() < (this.nextPoll || 0)) return;
    this.nextPoll = Date.now() + 2000;
    try {
      const resolution = this.app.adapter.localScreenSize(this.app);
      if (!this.resolution || this.resolution.width !== resolution.width || this.resolution.height !== resolution.height ||
          this.resolution.backingScale !== resolution.backingScale) {
        this.resolution = resolution; this.app.send({localComputer: {resolution}});
      }
    } catch (_) { /* Keep the last monitor size during a display transition. */ }
    try {
      const path = this.app.adapter.wallpaperPath(this.app) || '';
      if (path === this.path) return;
      let wallpaper = '';
      if (path) {
        const bytes = File.open(path).bytes(8 * 1024 * 1024), data = new Uint8Array(bytes);
        const type = data[0] === 0xff && data[1] === 0xd8 ? 'image/jpeg'
          : data[0] === 0x89 && data[1] === 0x50 ? 'image/png'
          : String.fromCharCode(...data.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...data.subarray(8, 12)) === 'WEBP' ? 'image/webp' : '';
        if (type) wallpaper = `data:${type};base64,${base64(bytes)}`;
      }
      this.app.send({localWallpaper: wallpaper});
      this.path = path;
    } catch (_) {
      // A new unreadable image must not leave the previous wallpaper visible.
      if (this.path) {
        this.path = undefined;
        this.app.send({localWallpaper:''});
      }
    }
  }
}
