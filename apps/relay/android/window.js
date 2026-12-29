import { SharedPreferences } from '../../../js/nicotine/android/preferences.js';
import { AndroidWebViewAdapter } from '../../../js/nicotine/android/webview.js';
import { Java } from '../../../js/jni/java.js';
import { HostDiscovery, isLocalAddress } from './discovery.js';

const Context = Java.type('android/content/Context');
export class Adapter extends AndroidWebViewAdapter {
  load() {
    const preferences = new SharedPreferences(this.activity, 'relay');
    try {
      const text = preferences.string('hosts', '[]');
      try { return JSON.parse(text); } catch (_) { return []; }
    } finally { preferences.close(); }
  }
  save(hosts) {
    const preferences = new SharedPreferences(this.activity, 'relay');
    try { preferences.writeStrings({hosts:JSON.stringify(hosts)}); }
    finally { preferences.close(); }
  }
  discover() {
    if (this.discovery) this.discovery.close();
    this.discovery = new HostDiscovery(this.activity);
    this.discovery.start();
  }
  hideKeyboard() {
    const manager=Context.method('getSystemService','(Ljava/lang/String;)Ljava/lang/Object;')(this.activity,'input_method');
    const token=Java.type('android/view/View').method('getWindowToken','()Landroid/os/IBinder;')(this.webview);
    try { Java.type('android/view/inputmethod/InputMethodManager').method('hideSoftInputFromWindow','(Landroid/os/IBinder;I)Z')(manager,token,0); }
    finally { Java.release(token); Java.release(manager); }
  }
  isLocalAddress(host) { return isLocalAddress(host); }
  resolve(id, host) { this.discovery?.resolve(id, host); }
  events() { return this.discovery ? this.discovery.drain() : []; }
  back() { this.app.send({back:true}); return true; }
  pause() { this.app.send({paused:true}); }
  close() {
    if (this.disposed) return;
    this.app.network?.shutdown();
    if (this.discovery) { this.discovery.close(); this.discovery = null; }
    super.close();
  }
}
