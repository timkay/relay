import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {JavascriptRdpViewer} from '../apps/relay/rdp/javascript/viewer.mjs';

const read = name => fs.readFileSync(new URL('../apps/relay/'+name,import.meta.url),'utf8');
function trace(events, platform='macos', osMajorType=4) {
  const scans=[];
  const client=Object.create(JavascriptRdpViewer.prototype);
  client.session={input:(type,flags,key)=>scans.push([type,flags,key])};
  const context=vm.createContext({window:{},nicotine:{platform},performance,taps:0,
    heldKeys:new Map(),deferredModifiers:[],workspaceMode:false,selection:{key:()=>false}});
  vm.runInContext(read('remote/keyboard.js'),context);
  const keyboard=context.keyboard=new context.window.RelayKeyboard(()=>client);
  const viewer=read('remote/viewer.js');
  vm.runInContext(viewer.slice(viewer.indexOf('  function flushModifiers()'),viewer.indexOf('  const cropMenu =')),context);
  vm.runInContext(read('rdp/javascript/desktop.js').replace(/^import .*;$/gm,'')
    .replace(/^export /gm,'')+'\nthis.Rdp = JavascriptRdp;',context);
  const desktop=Object.create(context.Rdp.prototype);
  desktop.network={app:{viewers:new Map([['test',{send:m=>Object.assign(keyboard,m)}]])}};
  desktop.computer={id:'test'};
  desktop.handle({stage:'server-capabilities',osMajorType});
  for (const [type,code,key,flags] of events) {
    context.keyInput({type,code,key,...flags,preventDefault(){},stopImmediatePropagation(){}});
  }
  return scans;
}
const meta=['keydown','MetaLeft','Meta',{metaKey:true}], up=['keyup','MetaLeft','Meta'];
const v=['keydown','KeyV','v',{metaKey:true}], end=['keyup','KeyV','v'];
const shortcut=[[4,256,91],[4,0,47],[4,32768,47],[4,33024,91]];
assert.deepEqual(trace([meta,v,up]),shortcut);
assert.deepEqual(trace([meta,v,end,up]),shortcut);
assert.deepEqual(trace([meta,v,up,['keydown','KeyV','v',{repeat:true}],end]),shortcut);
assert.deepEqual(trace([meta,v,up,['keydown','KeyV','v'],end]),[...shortcut,[4,0,47],[4,32768,47]]);
for (const [source,os] of [['macos',3],['macos',1],['linux',4]]) {
  assert.deepEqual(trace([meta,v,up,end],source,os),[shortcut[0],shortcut[1],shortcut[3],shortcut[2]]);
}
const ctrl={ctrlKey:true};
const letter=['keydown','KeyV','v',ctrl], release=['keyup','KeyV','v',ctrl];
const control=[[4,0,29],[4,0,47],[4,32768,47],[4,32768,29]];
assert.deepEqual(trace([letter,release]),control);
// A late repeat after a Command release must not leave Control pressed.
assert.deepEqual(trace([meta,v,up,['keydown','KeyV','v',{repeat:true,ctrlKey:true}],end]),shortcut);
assert.deepEqual(trace([letter,release,['keydown','KeyV','v'],end]),
  [...control,[4,0,47],[4,32768,47]]);
assert.deepEqual(trace([letter,release], 'macos', 1), [[4,0,47],[4,32768,47]]);
assert.deepEqual(trace([letter,release], 'linux', 4), [[4,0,47],[4,32768,47]]);
for (const [code,key] of [['CapsLock','CapsLock'],['CapsLock','Control'],['ControlLeft','Control']]) {
  assert.deepEqual(trace([['keydown',code,key,ctrl],letter,release,['keyup',code,key]]),control);
}
assert.deepEqual(trace([['keydown','CapsLock','CapsLock'],['keyup','CapsLock','CapsLock']]),[[4,0,58],[4,32768,58]]);
console.log('Mac to Unix RDP modifier scan codes passed');
