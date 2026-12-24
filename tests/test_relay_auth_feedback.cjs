const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const failures = [];
const context = vm.createContext({window:{RelayApple:{},RelayRFB:class {
  fail(detail, retryable) { failures.push({detail,retryable}); }
}}});
vm.runInContext(fs.readFileSync('apps/relay/remote/apple/session.js','utf8'),context);
const session = Object.create(context.window.RelayAppleRFB.prototype);
session.disposeTransport = () => {};
session.authenticationStage = 'apple-rsa-key';
session.fail('Remote computer disconnected.');
assert.match(failures.at(-1).detail,/checking the username and password/);
assert.doesNotMatch(failures.at(-1).detail,/password was not accepted/);
session.authenticationStage = 'apple-srp-proof';
assert.match(session.authenticationFailure('Apple connection closed'),/verifying the password/);
assert.equal(session.authenticationFailure('Invalid Apple SRP group'),'Invalid Apple SRP group');
session.authenticationStage = null;
session.connected = true;
session.fail('Remote computer disconnected.');
assert.deepEqual(failures.at(-1),{detail:'Remote computer disconnected.',retryable:true});
console.log('PASS: handshake feedback distinguishes account/password stages and preserves established reconnects');
