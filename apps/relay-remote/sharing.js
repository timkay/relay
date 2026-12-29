import { Java } from '../../js/jni/java.js';
import { SharedPreferences } from '../../js/nicotine/android/preferences.js';
import { siteLocalAddress } from '../../js/nicotine/android/lan.js';
import { globalSettingInt, startActivityInNewTask, startForegroundService } from '../../js/nicotine/android/components.js';

const HostState = Java.type('com/thingcontrol/relayremote/HostState');
const SharingIdentity = Java.type('com/thingcontrol/relayremote/SharingIdentity');
const ScreenshotFolder = Java.type('com/thingcontrol/relayremote/ScreenshotFolderActivity');

// The service outlives the WebView. Read its current identity on demand and
// keep passwords out of the once-per-second status updates.
export function sharingIdentity(activity, includePassword = false) {
  const identity = SharingIdentity.staticField('INSTANCE', 'Lcom/thingcontrol/relayremote/SharingIdentity;')();
  try {
    const signature = '(Landroid/content/Context;)Ljava/lang/String;';
    const name = SharingIdentity.method('name', signature)(identity, activity);
    return includePassword ? {name, password:SharingIdentity.method('password', signature)(identity, activity)} : {name};
  } finally { Java.release(identity); }
}

export function sharingStatus(activity) {
  const preferences = new SharedPreferences(activity, 'host');
  try {
    const settings = {
      sharingName: sharingIdentity(activity).name,
      mode: preferences.string('mode', 'mirror'),
      resolution: preferences.string('resolution', '2560x1440'),
      density: preferences.string('density', '160'),
    };
    const state = HostState.staticField('INSTANCE', 'Lcom/thingcontrol/relayremote/HostState;')();
    try {
      return {
        settings,
        paired: preferences.boolean('paired', false),
        screenshotFolderShared: ScreenshotFolder.staticMethod('hasAccess', '(Landroid/content/Context;)Z')(activity),
        wirelessDebuggingEnabled: globalSettingInt(activity, 'adb_wifi_enabled', 0) !== 0,
        remoteAccessReady: HostState.method('isRemoteAccessReady', '()Z')(state),
        sharingStatus: HostState.method('getSharingStatus', '()Ljava/lang/String;')(state),
        status: HostState.method('getStatus', '()Ljava/lang/String;')(state),
        address: siteLocalAddress(),
      };
    } finally { Java.release(state); }
  } finally { preferences.close(); }
}

export function sharingService(activity, action) {
  startForegroundService(activity, 'com.thingcontrol.relayremote.HostService', action);
}

export function setupPairing(activity, settingsOnly = false) {
  startActivityInNewTask(activity, 'com.thingcontrol.relayremote.ScreenshotFolderActivity',
    settingsOnly ? {'settings-only':true} : {});
}

export function configureSharing(activity, changes) {
  const options = {mode:['extended','mirror'],resolution:['2560x1440','1920x1080','1280x720'],density:['160','240','320']};
  for (const [key, value] of Object.entries(changes)) {
    if (Object.hasOwn(options, key) ? !options[key].includes(value) :
        key === 'sharingName' ? typeof value !== 'string' || value.length < 1 || value.length > 128 :
        key === 'sharingPassword' ? typeof value !== 'string' || value.length < 1 || value.length > 512 : true)
      throw Error('Invalid sharing setting: ' + key);
  }
  const preferences = new SharedPreferences(activity, 'host');
  try { preferences.writeStrings(changes); }
  finally { preferences.close(); }
  sharingService(activity, 'reconfigure');
}
