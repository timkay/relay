const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = name => fs.readFileSync('apps/relay/' + name, 'utf8');
const context = vm.createContext({window:{}, nicotine:{}});
vm.runInContext(source('remote/keyboard.js'), context);
vm.runInContext(source('rdp/javascript/desktop.js').replace(/^import .*;$/gm, '')
  .replace(/^export /gm, '') + '\nthis.Rdp = JavascriptRdp;', context);

function optionLetter(platform, osMajorType, code, key) {
  const sent = [];
  const keyboard = new context.window.RelayKeyboard(() => ({
    key:(symbol,down) => sent.push([symbol,down]),
  }));
  context.nicotine.platform = platform;
  const viewer = {send:message => { keyboard.rdpOptionLetters = message.rdpOptionLetters; }};
  const desktop = Object.create(context.Rdp.prototype);
  desktop.network = {app:{viewers:new Map([['test',viewer]])}};
  desktop.computer = {id:'test'};
  desktop.handle({stage:'server-capabilities',osMajorType});
  function press(type, code, key, altKey) {
    keyboard.event({type,code,key,altKey,preventDefault(){},stopImmediatePropagation(){}});
  }
  press('keydown','AltLeft','Alt',true);
  press('keydown',code,key,true);
  // Releasing Option first must still release the same letter.
  press('keyup','AltLeft','Alt',false);
  press('keyup',code,'b',false);
  return sent;
}
const chord = symbol => [[0xffe9,true],[symbol,true],[0xffe9,false],[symbol,false]];
assert.deepEqual(optionLetter('macos',4,'KeyB','∫'),chord(98));
assert.deepEqual(optionLetter('macos',1,'KeyF','ƒ'),chord(102));
assert.deepEqual(optionLetter('macos',4,'KeyY','z'),chord(122));
assert.deepEqual(optionLetter('macos',4,'ArrowLeft','ArrowLeft'),chord(0xff51));
for (const os of [0,2,3,6,7,undefined])
  assert.deepEqual(optionLetter('macos',os,'KeyB','∫'),chord(0x0100222b));
for (const local of ['linux','windows'])
  assert.deepEqual(optionLetter(local,4,'KeyB','∫'),chord(0x0100222b));
