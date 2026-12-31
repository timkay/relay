import assert from 'node:assert/strict';
import {computers} from '../apps/relay/remote/config.js';

const {rdpKey, selectEndpoint} = globalThis.RelayComputerIdentity;
const host = '127.0.0.1';
const first = {host, port:13390, fingerprint:'ab'.repeat(32)};
const second = {host, port:13389, fingerprint:'cd'.repeat(32)};
const reload = tile => computers(JSON.parse(JSON.stringify([tile])))[0];
let tile = reload({id:'acer', host, port:first.port, protocol:'rdp', x:1, y:0, serverKey:first});
assert.equal(rdpKey(tile, host, second.port), undefined);
selectEndpoint(tile, host, second.port, 'rdp');
assert.equal(tile.serverKey, undefined);
tile.serverKey = second;
tile = reload(tile);
assert.deepEqual(rdpKey(tile, host, first.port), first);
assert.equal(rdpKey(tile, 'another', first.port), undefined);
selectEndpoint(tile, host, first.port, 'rdp');
assert.deepEqual(tile.serverKey, first);
const replacement = {...first, fingerprint:'ef'.repeat(32)};
assert.notEqual(rdpKey(tile, host, first.port).fingerprint, replacement.fingerprint);
tile.serverKey = replacement;
for (const key of [second, replacement, second, replacement]) {
  selectEndpoint(tile, host, key.port, 'rdp');
  tile = reload(tile);
  assert.deepEqual(tile.serverKey, key);
  assert.equal(tile.otherRdpKeys.length, 1);
}
selectEndpoint(tile, 'another', first.port, 'rdp');
assert.equal(tile.serverKey, undefined);
selectEndpoint(tile, host, first.port, 'vnc');
assert.equal(tile.serverKey, undefined);
selectEndpoint(tile, host, first.port, 'rdp');
assert.deepEqual(tile.serverKey, replacement);
console.log('PASS: RDP endpoint switch, reload, replacement and isolation');

// Exercise the dialog before the edited port is saved.
const {readFileSync} = await import('node:fs');
const {runInNewContext} = await import('node:vm');
const source = readFileSync(new URL('../apps/relay/remote/desktop.js', import.meta.url), 'utf8');
const handler = source.slice(source.indexOf('if (message.remoteRdpCertificate &&'), source.indexOf('if (message.remoteKeyChanged)'));
function probe(key) {
  const certificateCheck = {request:'probe', checking:true};
  runInNewContext(handler, {
    message:{remoteRdpCertificate:{...key, request:'probe'}}, certificateCheck,
    current:tile, computers:[tile], RelayComputerIdentity:globalThis.RelayComputerIdentity,
    byId:()=>({}), connectionFeedback(){}, validateCredentials(){}
  });
  return certificateCheck;
}
assert.equal(probe(second).untrusted, false);
assert.match(probe({...second, fingerprint:first.fingerprint}).detail, /has changed/);
assert.match(probe({...second, port:13391}).detail, /not yet trusted/);
assert.deepEqual(tile.serverKey, replacement);
console.log('PASS: edited address checks trust before saving and distinguishes changed keys');
