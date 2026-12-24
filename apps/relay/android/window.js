import { SharedPreferences } from '../../../js/nicotine/android/preferences.js';
import { AndroidWebViewAdapter } from '../../../js/nicotine/android/webview.js';
import { Java } from '../../../js/jni/java.js';

const Discovery = Java.type('com/thingcontrol/relay/HostDiscovery');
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
    if (this.discovery) { Discovery.method('close','()V')(this.discovery); Java.release(this.discovery); }
    this.discovery = Discovery.constructor('(Landroid/content/Context;)V')(this.activity);
    Discovery.method('start','()V')(this.discovery);
  }
  hideKeyboard() {
    const manager=Context.method('getSystemService','(Ljava/lang/String;)Ljava/lang/Object;')(this.activity,'input_method');
    const token=Java.type('android/view/View').method('getWindowToken','()Landroid/os/IBinder;')(this.webview);
    try { Java.type('android/view/inputmethod/InputMethodManager').method('hideSoftInputFromWindow','(Landroid/os/IBinder;I)Z')(manager,token,0); }
    finally { Java.release(token); Java.release(manager); }
  }
  isLocalAddress(host) { return Discovery.staticMethod('isLocalAddress','(Ljava/lang/String;)Z')(host); }
  resolve(id, host) { Discovery.method('resolve','(Ljava/lang/String;Ljava/lang/String;)V')(this.discovery,id,host); }
  events() { return this.discovery ? JSON.parse(Discovery.method('drain','()Ljava/lang/String;')(this.discovery)) : []; }
  back() { this.app.send({back:true}); return true; }
  pause() { this.app.send({paused:true}); }
  close() {
    if (this.disposed) return;
    this.app.network?.shutdown();
    if (this.discovery) { Discovery.method('close','()V')(this.discovery); Java.release(this.discovery); this.discovery=null; }
    super.close();
  }
}
