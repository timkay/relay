import { MacRunLoopTimer } from '../../../js/nicotine/run-loop-timer-macos.js';
import { publishNativeVisibility } from './viewer-visibility.js';

// Window transitions and keyboard escape must keep running when Relay's layout
// WebView is hidden behind another Dock tab. AppKit owns this small timer.
export class MacRemoteTimer extends MacRunLoopTimer {
  constructor(app) {
    super(0.02, app.guarded(() => {
      const now = Date.now();
      app.edgeDwell?.tick(now);
      for (const client of app.network?.javascriptRdp?.values() || []) client.poll();
      app.clipboardSharing?.poll(now);
      for (const viewer of app.viewers.values()) {
        try {
          if (viewer.window && !viewer.closed) {
            const window = Native.objc(viewer.window);
            publishNativeVisibility(viewer,Boolean(window.u8.isVisible()) && !window.u8.isMiniaturized() &&
              !viewer.adapter.application.u8.isHidden());
          }
          viewer.tick(now);
        }
        catch (error) { console.error('Relay remote window: ' + error.message + '\n' + error.stack); throw error; }
      }
    }));
  }
}
