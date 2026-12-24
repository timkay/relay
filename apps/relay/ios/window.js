import { IOSWebViewAdapter } from '../../../js/nicotine/ios/webview.js';

export class Adapter extends IOSWebViewAdapter {
  load() {
    const ui = this.ui;
    this.preferences = ui.object(ui.klass('NSUserDefaults').ptr.standardUserDefaults());
    const value = this.preferences.ptr['stringForKey:'](ui.string('relay.hosts'));
    if (Native.isNull(value)) return [];
    try { const hosts = JSON.parse(ui.text(value)); return Array.isArray(hosts) ? hosts : []; }
    catch (_) { return []; }
  }
  save(hosts) {
    this.preferences.void['setObject:forKey:'](this.ui.string(JSON.stringify(hosts)), this.ui.string('relay.hosts'));
  }
  discover() {
    const ui = this.ui;
    if (!this.discovery) {
      const bundle = ui.object(ui.klass('NSBundle').ptr.mainBundle());
      const path = ui.text(bundle.ptr.privateFrameworksPath()) + '/RelayDiscovery.framework/RelayDiscovery';
      if (Native.isNull(ui.system.ptr.dlopen(path, 2))) throw Error('Cannot load Relay discovery adapter');
      this.discovery = ui.create('RelayDiscovery');
    }
    this.discovery.void.start();
  }
  resolve(id, host) { this.discovery.void['resolve:host:'](this.ui.string(id), this.ui.string(host)); }
  isLocalAddress(host) {
    // load() precedes discovery at startup; local checking starts after discover().
    return !!this.discovery?.u8['isLocalAddress:'](this.ui.string(String(host || '')));
  }
  events() { return this.discovery ? JSON.parse(this.ui.text(this.discovery.ptr.drain())) : []; }
  hideKeyboard() { this.web?.u8['endEditing:'](Native.u8(1)); }
  pause() { this.app.send({paused:true}); }
  resume() { this.app.send({paused:false}); }
  close() {
    if (this.disposed) return;
    try { this.app.network?.shutdown(); this.discovery?.void.close(); }
    finally { this.discovery = null; super.close(); }
  }
}
