// RFB uses X keysyms: Super/Windows is Command on a Mac; Alt is Option.
(() => {
  const symbols = {
    Backspace: 0xff08, Tab: 0xff09, Enter: 0xff0d, Escape: 0xff1b,
    Insert: 0xff63, Delete: 0xffff, Home: 0xff50, End: 0xff57,
    ArrowLeft: 0xff51, ArrowUp: 0xff52, ArrowRight: 0xff53, ArrowDown: 0xff54,
    PageUp: 0xff55, PageDown: 0xff56, Clear: 0xff0b, Pause: 0xff13,
    ScrollLock: 0xff14, PrintScreen: 0xff61, ContextMenu: 0xff67,
    CapsLock: 0xffe5, NumLock: 0xff7f, Shift: 0xffe1, Control: 0xffe3,
    Alt: 0xffe9, AltGraph: 0xfe03, Meta: 0xffeb, OS: 0xffeb, Super: 0xffeb,
    AudioVolumeDown: 0x1008ff11, AudioVolumeMute: 0x1008ff12,
    AudioVolumeUp: 0x1008ff13, MediaPlayPause: 0x1008ff14,
    MediaStop: 0x1008ff15, MediaTrackPrevious: 0x1008ff16, MediaTrackNext: 0x1008ff17,
  };
  const physical = {
    ShiftRight: 0xffe2, ControlRight: 0xffe4, AltRight: 0xffea,
    MetaLeft: 0xffeb, MetaRight: 0xffec, OSLeft: 0xffeb, OSRight: 0xffec,
    NumpadEnter: 0xff8d,
  };
  function symbol(event) {
    if (event.key === 'AltGraph') return symbols.AltGraph;
    if (physical[event.code]) return physical[event.code];
    if (symbols[event.key]) return symbols[event.key];
    if (/^F([1-9]|[12]\d|3[0-5])$/.test(event.key)) return 0xffbd + Number(event.key.slice(1));
    if ([...event.key].length !== 1) return 0;
    const point = event.key.codePointAt(0);
    return point <= 255 ? point : 0x01000000 | point;
  }
  window.RelayKeyboard = class {
    static keysym(event) { return symbol(event); }
    constructor(client, escape) {
      this.client = client;
      this.escape = escape;
      this.pressed = new Map();
      this.commandLetters = new Set();
    }
    event(event, value = symbol(event)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.type === 'keypress') return;
      if (event.key === 'Escape' && event.ctrlKey && event.shiftKey) {
        this.release(); this.escape(); return;
      }
      const code = event.code || event.key, down = event.type === 'keydown';
      if (this.macUnixRdp) {
        if (/^Key[A-Z]$/.test(code)) {
          if ((!down || event.repeat) && !this.pressed.has(code)) return;
          if (down && event.metaKey && !this.pressed.has(code)) this.commandLetters.add(code);
          if (!down) this.commandLetters.delete(code);
        }
        // A remapped key can supply ctrlKey without a separate Control event.
        // Keep the synthetic modifier scoped to the observed shortcut.
        const held = [...this.pressed.values()];
        if (down && event.ctrlKey && !held.includes(0xffe3) && !held.includes(0xffe4) &&
            value !== 0xffe3 && value !== 0xffe4)
          this.native({code:'inferred-control',symbol:0xffe3,down:true});
        if (this.pressed.has('inferred-control') && down && !event.ctrlKey)
          this.native({code:'inferred-control',symbol:0xffe3,down:false});
        // WebKit may omit the letter key-up under Command. End the shortcut
        // before Super comes up so the remote cannot repeat an unmodified key.
        if (!down && (value === 0xffeb || value === 0xffec) && !event.metaKey) {
          for (const letter of this.commandLetters)
            this.native({code:letter, symbol:0, down:false});
          this.commandLetters.clear();
        }
      }
      // Windowed Mac viewers receive WebKit's composed Option character (e.g. ∫).
      // RDP needs the letter scan code alongside the separately sent Alt key.
      if (this.rdpOptionLetters && event.altKey && /^Key[A-Z]$/.test(event.code) &&
          (value > 127 || event.key === 'Dead')) {
        value = event.code[3].toLowerCase().charCodeAt(0);
      }
      this.native({code, symbol:value, down});
      if (!down && this.pressed.has('inferred-control'))
        this.native({code:'inferred-control',symbol:0xffe3,down:false});
    }
    native(event) {
      const client = this.client();
      if (!client) return;
      // Shift+Tab is still Tab with Shift held, not a different remote key.
      let value = event.symbol === 0xfe20 ? 0xff09 : event.symbol;
      const held = this.pressed.get(event.code);
      if (held) value = held; // Match repeats and releases even if modifiers changed.
      if (!value) return;
      if (event.down) this.pressed.set(event.code, value);
      else this.pressed.delete(event.code);
      client.key(value, event.down);
      // Diagnose remote shortcuts without recording ordinary typed text.
      const command = [...this.pressed.values()].some(key => key === 0xffeb || key === 0xffec);
      const alt = [...this.pressed.values()].some(key => key === 0xffe9 || key === 0xffea);
      if (value === 0xffe9 || value === 0xffea ||
          alt && [66,98,70,102,0xff51,0xff53].includes(value)) {
        client.log?.({event:'alt-shortcut-input', reason:
          (event.down ? 'Down ' : 'Up ') + '0x' + value.toString(16) +
          '; Alt ' + (alt ? 'held' : 'released') + '; Command ' + (command ? 'held' : 'released')});
      }
      if (value === 0xffeb || value === 0xffec) {
        client.log?.({event: 'command-key-input', reason: event.down ? 'pressed' : 'released'});
      } else if (event.down && command && [67, 99, 86, 118].includes(value)) {
        const control = [...this.pressed.values()].some(key => key === 0xffe3 || key === 0xffe4);
        client.log?.({event: 'command-shortcut-input', reason: (value === 67 || value === 99 ? 'Copy' : 'Paste') +
          '; Control ' + (control ? 'held' : 'not held') + '; Alt ' + (alt ? 'held' : 'not held')});
      }
    }
    release() {
      this.client()?.release();
      this.pressed.clear();
      this.commandLetters.clear();
    }
  };
})();
