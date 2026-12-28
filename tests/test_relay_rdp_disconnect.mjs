import assert from 'node:assert/strict';
import {rdpFailure} from '../apps/relay/rdp/retry.js';

for (const connected of [false, true]) {
  const error = rdpFailure(0x10001, 'RDP server error 0x1', connected);
  assert.match(error.message, /server disconnected Relay .*RDP 0x1/);
  assert.match(error.message, /If .*locked, unlock it and reconnect/);
  assert.equal(error.retryable, connected);
  assert.equal(error.authenticationRejected, false);
}
assert.equal(rdpFailure(0x20001, 'Other failure').message, 'Other failure');
assert.match(rdpFailure(0x10005, '').message, /took over/);
