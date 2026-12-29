import {WebViewWindow} from '../../js/nicotine/webview-window.js';
import {encodeText} from '../../js/nicotine/encode-text.js';
import {File} from '../../js/nicotine/file.js';
import {AndroidWebViewAdapter} from '../../js/nicotine/android/webview.js';
import {finishAndRemoveTask, requestNotifications} from '../../js/nicotine/android/components.js';
import {configureSharing, setupPairing, sharingIdentity, sharingService, sharingStatus} from './sharing.js';

class RelayRemote extends WebViewWindow {
  constructor() {
    super({adapter:new AndroidWebViewAdapter(), id:'relay-remote', title:'Relay Remote',
      identifier:'com.thingcontrol.relayremote', url:'https://relay-remote.nicotine.invalid/',
      page:()=>{}, documentHTML:'', reload:false});
  }
  run() {
    this.prepare();
    this.documentHTML = new File('./index.html').text().replace('<!-- relay-remote:logo -->',
      () => new File('./icon.svg').text().replace('width="256" height="256"','width="40" height="40"')).replace('/* relay-remote:view */',
      () => new File('./view.js').text());
    sharingService(this.adapter.activity, 'prepare');
    requestNotifications(this.adapter.activity, 10);
    this.adapter.watch(() => this.send(), 1000);
    return this.adapter.runWebView(this);
  }
  send(extra = {}) {
    const state = sharingStatus(this.adapter.activity);
    this.evaluate?.('window.receive(' + JSON.stringify({...state, ...extra}) + ')');
  }
  handleMessage(text) {
    const message = JSON.parse(text);
    const {activity} = this.adapter;
    if (message.action === 'ready' || message.action === 'poll') this.send();
    else if (message.action === 'configure') {
      configureSharing(activity, message.changes);
      this.send();
    } else if (message.action === 'credentials') {
      this.send({credentials:sharingIdentity(activity, true)});
    } else if (message.action === 'save-credentials') {
      const name = typeof message.name === 'string' ? message.name.trim() : '';
      const password = typeof message.password === 'string' ? message.password : '';
      if (!name || name.includes('\0') || name.length > 100 || encodeText(name).byteLength > 120)
        this.send({error:'Enter a name of at most 120 UTF-8 bytes.'});
      else if (!password || password.length > 512) this.send({error:'Use 1–512 characters for the password.'});
      else { configureSharing(activity, {sharingName:name, sharingPassword:password}); this.send({credentialsSaved:true}); }
    } else if (message.action === 'setup-pairing') {
      try {
        console.log('Remote access setup requested');
        setupPairing(activity);
      } catch (error) {
        console.error('Remote access setup: ' + error.message);
        this.send({status:'Could not open remote access setup: ' + error.message});
      }
    } else if (message.action === 'wireless') setupPairing(activity, true);
    else if (message.action === 'quit') {
      sharingService(activity, 'quit');
      finishAndRemoveTask(activity);
    } else if (message.action === 'about') this.adapter.showAbout?.(this);
  }
}
new RelayRemote().start();
