// Exercise the actual sharing and Android component modules with a fake JVM.
import assert from 'node:assert/strict';

const activity = {}, references = new Set(), calls = [], saved = new Map();
let passwordReads = 0, sdk = 33, failLaunch = false;
function reference(fields = {}) {
  references.add(fields);
  return fields;
}
const bindings = {
  INSTANCE: () => reference(),
  name: () => 'demo',
  password: () => { passwordReads++; return 'fixture'; },
  getSharedPreferences: (_, name, mode) => {
    assert.equal(name, 'host');
    assert.equal(mode, 0);
    return reference();
  },
  getString: (_, key, fallback) => saved.get(key) ?? fallback,
  getBoolean: () => false,
  edit: () => reference(),
  putString: (_, key, value) => { saved.set(key, value); return reference(); },
  apply: () => {},
  hasAccess: () => false,
  getContentResolver: () => reference(),
  getInt: (_, key) => { assert.equal(key, 'adb_wifi_enabled'); return 1; },
  isRemoteAccessReady: () => false,
  getSharingStatus: () => 'Idle',
  getStatus: () => 'Ready',
  getNetworkInterfaces: () => null,
  SDK_INT: () => sdk,
  checkSelfPermission: () => -1,
  requestPermissions: (_, permissions, code) => calls.push([permissions.values, code]),
  '<init>': () => reference(),
  getPackageName: () => 'com.thingcontrol.relayremote',
  setClassName: (intent, owner, name) => {
    assert.equal(owner, 'com.thingcontrol.relayremote');
    intent.name = name;
    return reference();
  },
  setAction: (intent, action) => { intent.action = action; return reference(); },
  startForegroundService: (_, intent) => { calls.push(intent); return reference(); },
  FLAG_ACTIVITY_NEW_TASK: () => 0x10000000,
  addFlags: (intent, flags) => { intent.flags = flags; return reference(); },
  putExtra: (intent, key, value) => { intent[key] = value; return reference(); },
  startActivity: (_, intent) => {
    if (failLaunch) throw Error('Activity unavailable');
    calls.push(intent);
  },
};
globalThis.__jni = {
  findClass: name => name,
  bind: (type, member) => bindings[member] || (() => { throw Error(type + '.' + member); }),
  array: (_, values) => reference({values}),
  release: value => assert(references.delete(value), 'Unexpected JNI release'),
};
const {requestNotifications} = await import('../js/nicotine/android/components.js');
const {configureSharing, sharingIdentity, sharingStatus, setupPairing, sharingService} =
  await import('../apps/relay-remote/sharing.js');

sharingService(activity, 'prepare');
assert.deepEqual(calls.pop(), {name:'com.thingcontrol.relayremote.HostService', action:'prepare'});
const status = sharingStatus(activity);
assert.equal(status.settings.sharingName, 'demo');
assert.equal(status.settings.mode, 'mirror');
assert.equal(status.wirelessDebuggingEnabled, true);
assert.equal(passwordReads, 0);
assert.deepEqual(sharingIdentity(activity, true), {name:'demo', password:'fixture'});
assert.equal(passwordReads, 1);
assert.throws(() => configureSharing(activity, {mode:'extended', density:'unknown'}), /Invalid sharing setting/);
assert.equal(saved.size, 0);
assert.equal(calls.length, 0);
configureSharing(activity, {mode:'extended'});
assert.equal(calls.pop().action, 'reconfigure');
assert.equal(sharingStatus(activity).settings.mode, 'extended');
setupPairing(activity, true);
assert.deepEqual(calls.pop(), {name:'com.thingcontrol.relayremote.ScreenshotFolderActivity',
  'settings-only':true, flags:0x10000000});
failLaunch = true;
assert.throws(() => setupPairing(activity), /Activity unavailable/);
requestNotifications(activity, 10);
assert.deepEqual(calls.pop(), [['android.permission.POST_NOTIFICATIONS'], 10]);
sdk = 32;
requestNotifications(activity, 10);
assert.equal(calls.length, 0);
assert.equal(references.size, 0);
console.log('Relay Remote status, credentials, settings, service intents, notification request and JNI cleanup passed');
