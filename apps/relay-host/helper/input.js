import {Java} from '../../../js/jni/java.js';

const Key = Java.type('android/view/KeyEvent');
const Motion = Java.type('android/view/MotionEvent');
const Event = Java.type('android/view/InputEvent');
const Manager = Java.type('android/hardware/input/InputManager');
const CharacterMap = Java.type('android/view/KeyCharacterMap');
const Clock = Java.type('android/os/SystemClock');
const uptime = () => Clock.staticMethod('uptimeMillis','()J')();
const codes = new Map([
  [0xff08,67],[0xff09,61],[0xfe20,61],[0xff0d,66],[0xff8d,66],[0xff1b,111],
  [0xff50,122],[0xff51,21],[0xff52,19],[0xff53,22],[0xff54,20],[0xff55,92],
  [0xff56,93],[0xff57,123],[0xff63,124],[0xffff,112],[0xffe1,59],[0xffe2,60],
  [0xffe3,113],[0xffe4,114],[0xffe5,115],[0xffe7,57],[0xffe8,58],
  [0xffe9,117],[0xffeb,117],[0xffea,118],[0xffec,118],
  [0x1008ff26,4], // XF86Back: remote navigation, not Escape or Backspace.
]);
const modifiers = new Map([[59,64],[60,128],[113,8192],[114,16384],[57,16],[58,32],[117,131072],[118,262144]]);

// Android consumes display-targeted events. X key mapping, button transitions
// and reserved edge gestures belong to the app and remain visible here.
export class Input {
  constructor(context, displayId, width, height) {
    this.displayId = displayId; this.width = width; this.height = height;
    this.manager = Java.type('android/content/Context').method('getSystemService','(Ljava/lang/String;)Ljava/lang/Object;')(context,'input');
    this.characters = CharacterMap.staticMethod('load','(I)Landroid/view/KeyCharacterMap;')(-1);
    this.pressed = new Map(); this.buttons = 0; this.downSince = 0n; this.x = 0; this.y = 0;
  }
  resize(width,height) { this.width = width; this.height = height; }
  meta() {
    let value = 0;
    for (const press of this.pressed.values()) value |= modifiers.get(press.code) || 0;
    return Key.staticMethod('normalizeMetaState','(I)I')(value);
  }
  send(event, motion = false) {
    try {
      Event.method('setDisplayId','(I)V')(event,this.displayId);
      if (!Manager.method('injectInputEvent','(Landroid/view/InputEvent;I)Z')(this.manager,event,0))
        throw Error('Android rejected input for display ' + this.displayId);
    } finally {
      if (motion) Motion.method('recycle','()V')(event);
      Java.release(event);
    }
  }
  mapping(symbol, now) {
    const code = codes.get(symbol) ?? (symbol >= 0xffbe && symbol <= 0xffc9 ? 131 + symbol - 0xffbe : null);
    if (code !== null) return {code,meta:0,since:now,repeat:0};
    const unicode = symbol >>> 24 === 1 ? symbol & 0xffffff : symbol;
    if (unicode < 32 || unicode > 0x10ffff || unicode >= 0xd800 && unicode <= 0xdfff || unicode >= 0xff00 && unicode <= 0xffff) return null;
    const characters = Java.array('[C',String.fromCodePoint(unicode).split('').map(char => char.charCodeAt(0)));
    let events;
    try {
      events = CharacterMap.method('getEvents','([C)[Landroid/view/KeyEvent;')(this.characters,characters);
      if (!events) return null;
      const values = Java.elements('[Landroid/view/KeyEvent;',events);
      let mapped = null;
      try {
        for (const event of values) {
          const keyCode = Key.method('getKeyCode','()I')(event);
          if (!mapped && Key.method('getAction','()I')(event) === 0 && !Key.staticMethod('isModifierKey','(I)Z')(keyCode))
            mapped = {code:keyCode,meta:Key.method('getMetaState','()I')(event),since:now,repeat:0};
        }
      } finally { for (const value of values) Java.release(value); }
      return mapped;
    } finally { if (events) Java.release(events); Java.release(characters); }
  }
  key(bytes) {
    const symbol = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength).getUint32(4);
    const down = bytes[1] !== 0, now = uptime();
    let press = this.pressed.get(symbol);
    if (down) {
      if (press) press.repeat++;
      else { press = this.mapping(symbol,now); if (press) this.pressed.set(symbol,press); }
    } else this.pressed.delete(symbol);
    if (!press) return;
    this.send(Key.constructor('(JJIIIIIIII)V')(press.since,now,down ? 0 : 1,
      press.code,down ? press.repeat : 0,this.meta() | press.meta,-1,0,0,257));
  }
  navigation(code) {
    const now = uptime();
    this.send(Key.constructor('(JJIIIIIIII)V')(now,now,0,code,0,0,-1,0,0,257));
    this.send(Key.constructor('(JJIIIIIIII)V')(now,uptime(),1,code,0,0,-1,0,0,257));
  }
  motion(action,state,actionButton = 0,vertical = 0,horizontal = 0) {
    const Properties = Java.type('android/view/MotionEvent$PointerProperties');
    const Coordinates = Java.type('android/view/MotionEvent$PointerCoords');
    const properties = Properties.constructor('()V')(), coordinates = Coordinates.constructor('()V')();
    let propertyArray, coordinateArray;
    try {
      Properties.field('id','I')(properties,0); Properties.field('toolType','I')(properties,3);
      Coordinates.field('x','F')(coordinates,this.x); Coordinates.field('y','F')(coordinates,this.y);
      Coordinates.field('pressure','F')(coordinates,state ? 1 : 0); Coordinates.field('size','F')(coordinates,1);
      Coordinates.method('setAxisValue','(IF)V')(coordinates,9,vertical);
      Coordinates.method('setAxisValue','(IF)V')(coordinates,10,horizontal);
      propertyArray = Java.array('[Landroid/view/MotionEvent$PointerProperties;',[properties]);
      coordinateArray = Java.array('[Landroid/view/MotionEvent$PointerCoords;',[coordinates]);
      const now = uptime();
      const event = Motion.staticMethod('obtain','(JJII[Landroid/view/MotionEvent$PointerProperties;[Landroid/view/MotionEvent$PointerCoords;IIFFIIII)Landroid/view/MotionEvent;')(
        this.downSince || now,now,action,1,propertyArray,coordinateArray,this.meta(),state,1,1,0,0,8194,0);
      if (actionButton) Motion.method('setActionButton','(I)V')(event,actionButton);
      this.send(event,true);
    } finally { for (const value of [coordinateArray,propertyArray,coordinates,properties]) if (value) Java.release(value); }
  }
  pointer(bytes) {
    const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength), mask = bytes[1], next = mask & 7;
    this.x = Math.max(0,Math.min(this.width - 1,view.getUint16(2)));
    this.y = Math.max(0,Math.min(this.height - 1,view.getUint16(4)));
    if (!this.buttons && next === 1 && (this.x < 24 || this.x >= this.width - 24 || this.y >= this.height - 24)) {
      this.gesture = {x:this.x,y:this.y}; this.downSince = uptime(); this.buttons = next; return;
    }
    if (this.gesture) {
      if (next & 1) { this.buttons = 1; return; }
      const origin = this.gesture, elapsed = Number(uptime() - this.downSince);
      let navigation;
      if (origin.y >= this.height - 24 && origin.y - this.y >= 80 && Math.abs(this.x - origin.x) < this.height / 3)
        navigation = elapsed >= 650 ? 187 : 3;
      else if (origin.x < 24 && this.x - origin.x >= 80 || origin.x >= this.width - 24 && origin.x - this.x >= 80) navigation = 4;
      this.gesture = null; this.buttons = 0; this.downSince = 0n;
      if (navigation) this.navigation(navigation);
      else { this.motion(0,1); this.motion(11,1,1); this.motion(12,0,1); this.motion(1,0); }
      return;
    }
    if (!this.buttons && next) { this.downSince = uptime(); this.motion(0,next); }
    else if (next === this.buttons) this.motion(next ? 2 : 7,next);
    for (const button of [1,2,4]) {
      if (next & button && !(this.buttons & button)) this.motion(11,next,button);
      if (!(next & button) && this.buttons & button) this.motion(12,next,button);
    }
    if (this.buttons && !next) { this.motion(1,0); this.downSince = 0n; }
    this.buttons = next;
    const vertical = (mask & 8 ? 1 : 0) - (mask & 16 ? 1 : 0);
    const horizontal = (mask & 64 ? 1 : 0) - (mask & 32 ? 1 : 0);
    if (vertical || horizontal) this.motion(8,next,0,vertical,horizontal);
  }
  close() {
    for (const symbol of [...this.pressed.keys()]) {
      const bytes = new Uint8Array(8); bytes[0] = 4; new DataView(bytes.buffer).setUint32(4,symbol); this.key(bytes);
    }
    if (this.buttons && !this.gesture) this.motion(1,0);
    this.buttons = 0; this.gesture = null; this.downSince = 0n;
    Java.release(this.characters); Java.release(this.manager);
  }
}
