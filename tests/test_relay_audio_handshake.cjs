const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

async function check(ready) {
  const timers = new Map(), sockets = [], window = {RelayApple: {Acknowledgements: class { update() {} }}};
  class Socket { constructor() { sockets.push(this); } }
  class AudioContext {
    state = "running";
    resume() { return Promise.resolve(); }
  }
  window.AudioContext = AudioContext;
  window.removeEventListener = () => {};
  vm.runInNewContext(fs.readFileSync('apps/relay/remote/apple/audio.js', 'utf8'), {
    window, WebSocket: Socket, ArrayBuffer, TextDecoder,
    setTimeout(callback) { timers.set(1, callback); return 1; },
    clearTimeout(id) { timers.delete(id); }, setInterval() {},
  });
  const playback = Object.create(window.RelayApple.AudioPlayback.prototype);
  Object.assign(playback, {rfb: {log() {}}});
  const started = playback.start();
  const message = value => sockets[0].onmessage({data: new TextEncoder().encode(JSON.stringify(value)).buffer});
  message({decoderTiming: {blocks: 0}});
  assert.equal(timers.size, 1, 'Decoder diagnostics must not cancel the readiness deadline');
  if (ready) {
    message({ready: true});
    await started;
    assert.equal(playback.ready, true);
    assert.equal(timers.size, 0, 'Ready cancels the deadline');
  } else {
    timers.get(1)();
    await assert.rejects(started, /Audio decoder timed out/);
  }
}
(async () => {
  await check(false); await check(true);
  console.log('Audio decoder readiness deadline survives diagnostics and clears on ready');
})().catch(error => { console.error(error); process.exitCode = 1; });
