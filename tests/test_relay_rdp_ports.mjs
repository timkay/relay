import assert from 'node:assert/strict';
import {computers} from '../apps/relay/remote/config.js';

const {rdpFingerprints, rdpServerKey, rememberRdpKey, selectEndpoint} = globalThis.RelayComputerIdentity;
const host = '127.0.0.1';
const first = {host, port:13390, fingerprint:'ab'.repeat(32)};
const second = {host, port:13389, fingerprint:'cd'.repeat(32)};
const reload = tile => computers(JSON.parse(JSON.stringify([tile])))[0];
let tile = reload({id:'acer', host, port:first.port, protocol:'rdp', x:1, y:0, serverKey:first});
assert.deepEqual(rdpFingerprints(tile, host), [first.fingerprint]);
selectEndpoint(tile, host, second.port, 'rdp');
tile = reload(tile);
assert.equal(rdpServerKey(tile).port, second.port);
assert.equal(rdpServerKey(tile).fingerprint, first.fingerprint);
rememberRdpKey(tile, second);
tile = reload(tile);
assert.deepEqual(rdpServerKey(tile).fingerprints, [second.fingerprint, first.fingerprint]);
assert(tile.rdpKeys.every(key => !('port' in key)));
assert.equal(tile.serverKey, undefined);
assert.deepEqual(rdpFingerprints(tile, 'another'), []);
assert.deepEqual(rdpFingerprints({id:'another'}, host), []);
const vnc = reload({...tile, protocol:'vnc', backend:'vnc', serverKey:second});
assert.deepEqual(vnc.serverKey, second);
selectEndpoint(vnc, host, first.port, 'vnc');
assert.equal(vnc.serverKey, undefined);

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
const extra = ['11','22','33','44'].map(pair => ({host, fingerprint:pair.repeat(32)}));
for (const key of extra.slice(0,3)) rememberRdpKey(tile, key);
assert.equal(probe({...first, port:13391}).untrusted, false);
assert.equal(probe({...second, port:first.port}).untrusted, false);
assert.match(probe(extra[3]).detail, /has changed/);
assert.match(probe({...first, host:'elsewhere'}).detail, /not yet trusted/);
assert.equal(tile.rdpKeys.at(-1).fingerprint, first.fingerprint, 'Probes must not change recency');

// Use the production authentication callback, including its stale-route guard.
const network = readFileSync(new URL('../apps/relay/connections/network.js', import.meta.url), 'utf8');
const method = network.slice(network.indexOf('  rdpAuthenticated('), network.indexOf('  viewerURL('));
const authenticated = runInNewContext('({' + method + '})', {RelayComputerIdentity:globalThis.RelayComputerIdentity});
authenticated.app = {computers:[tile], notify() {}};
const route = {id:tile.id, originalHost:host, originalPort:tile.port};
authenticated.rdpAuthenticated({...route, originalPort:1}, first.fingerprint);
authenticated.rdpAuthenticated(route, extra[3].fingerprint);
assert.equal(tile.rdpKeys.at(-1).fingerprint, first.fingerprint);
authenticated.rdpAuthenticated(route, first.fingerprint);
rememberRdpKey(tile, extra[3]);
tile = reload(tile);
assert.deepEqual(rdpFingerprints(tile, host), [extra[3],first,extra[2],extra[1],extra[0]].map(key => key.fingerprint));
assert.equal(probe(second).untrusted, true);
assert.equal(probe(first).untrusted, false);
console.log('PASS: cross-port RDP trust, approval, LRU, reload and isolation');
