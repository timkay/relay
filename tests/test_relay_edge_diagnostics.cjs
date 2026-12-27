const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const context = vm.createContext({window:{}});
for (const file of ['diagnostics.js','rfb.js']) {
  vm.runInContext(fs.readFileSync('apps/relay/remote/' + file, 'utf8'), context);
}
const entries = [], positions = [];
const client = new context.window.RelayRFB({
  canvas:{getContext() {}},
  log:entry => entries.push(entry),
  send:bytes => {
    const data = new DataView(bytes.buffer);
    positions.push([data.getUint16(2),data.getUint16(4)]);
  },
});
Object.assign(client,{connected:true,width:1920,height:1080});
assert.equal(context.RelayDiagnostics.shouldLog('pointer-edge-input'), false);
client.pointer(400,0);
assert.equal(entries.length,0);
context.RelayDiagnostics.enabled = true;
client.pointer(400,200);
client.pointer(400,3);
client.pointer(500,0);
client.pointer(500,200);
client.pointer(-3,900,0,false);
assert.deepEqual(entries.map(entry => entry.edge), ['top','left']);
assert.equal(entries[0].reason,'Input at 400,3, buttons 0');
assert.equal(entries[1].reason,'Automatic at 0,900, buttons 0');
assert.deepEqual(positions,[[400,0],[400,200],[400,3],[500,0],[500,200],[0,900]]);

const visibility = fs.readFileSync('apps/relay/windows/viewer-visibility.js','utf8');
const publish = vm.runInContext(visibility.replace('export function','function') + '\npublishNativeVisibility',context);
const changes = [];
const viewer = {send() {},parent:{logProtocol:(_, entry) => changes.push(entry.reason)}};
publish(viewer,true);
publish(viewer,false);
publish(viewer,false,true);
publish(viewer,true);
assert.deepEqual(changes,['visible','hidden','visible']);
console.log('Relay edge diagnostics record visibility transitions and outgoing edge crossings');
