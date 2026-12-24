// Local display of submitted RFB key and mouse events. Nothing is stored or sent back
// to the host: the overlay retains only the six most recent transitions.
(() => {
  const names = new Map([
    [0xff08, 'Backspace'], [0xff09, 'Tab'], [0xff0d, 'Enter'], [0xff1b, 'Escape'],
    [0xff63, 'Insert'], [0xffff, 'Delete'], [0xff50, 'Home'], [0xff57, 'End'],
    [0xff51, 'Left'], [0xff52, 'Up'], [0xff53, 'Right'], [0xff54, 'Down'],
    [0xff55, 'Page Up'], [0xff56, 'Page Down'], [0xff8d, 'Keypad Enter'],
    [0xffe1, 'Left Shift'], [0xffe2, 'Right Shift'],
    [0xffe3, 'Left Ctrl'], [0xffe4, 'Right Ctrl'], [0xffe5, 'Caps Lock'],
    [0xffe7, 'Left Meta'], [0xffe8, 'Right Meta'],
    [0xffe9, 'Left Alt'], [0xffea, 'Right Alt'],
    [0xffeb, 'Left Super'], [0xffec, 'Right Super'],
    [0xfe03, 'AltGr'], [0xff7f, 'Num Lock'], [0xff14, 'Scroll Lock'],
    [0xff13, 'Pause'], [0xff61, 'Print Screen'], [0xff67, 'Menu'], [32, 'Space'],
    [0x1008ff11, 'Volume Down'], [0x1008ff12, 'Mute'], [0x1008ff13, 'Volume Up'],
    [0x1008ff14, 'Play/Pause'], [0x1008ff15, 'Stop'],
    [0x1008ff16, 'Previous Track'], [0x1008ff17, 'Next Track'],
  ]);
  const modifiers = [
    ['Ctrl', 0xffe3, 0xffe4], ['Alt', 0xffe9, 0xffea],
    ['Shift', 0xffe1, 0xffe2], ['Super', 0xffeb, 0xffec],
    ['Meta', 0xffe7, 0xffe8], ['AltGr', 0xfe03],
  ];
  function name(symbol) {
    if (names.has(symbol)) return names.get(symbol);
    if (symbol >= 0xffbe && symbol <= 0xffe0) return 'F' + (symbol - 0xffbd);
    if (symbol >= 0xffb0 && symbol <= 0xffb9) return 'Keypad ' + (symbol - 0xffb0);
    const point = (symbol & 0xff000000) === 0x01000000 ? symbol & 0xffffff : symbol;
    if ((point >= 33 && point <= 126) || (point >= 160 && point <= 255) ||
        ((symbol & 0xff000000) === 0x01000000 && point <= 0x10ffff &&
          !(point >= 0xd800 && point <= 0xdfff))) return String.fromCodePoint(point);
    return 'Unknown';
  }
  // Label the intended Mac keys while retaining the exact transmitted keysym.
  // This is a local input display, not a remote-app acknowledgement.
  const macModifiers = [
    ['⌃', 0xffe3, 0xffe4], ['⇧', 0xffe1, 0xffe2],
    ['⌥', 0xffe7, 0xffe8], ['⌘', 0xffeb, 0xffec],
  ];
  function macName(symbol) {
    if (symbol === 0xffe3 || symbol === 0xffe4) return 'Control ⌃';
    if (symbol === 0xffe1 || symbol === 0xffe2) return 'Shift ⇧';
    if (symbol === 0xffe7 || symbol === 0xffe8) return 'Option ⌥';
    if (symbol === 0xffeb || symbol === 0xffec) return 'Command ⌘';
    if (symbol === 0xff08) return 'Delete ⌫';
    if (symbol === 0xffff) return 'Forward Delete ⌦';
    if (symbol === 0xff0d) return 'Return ↩';
    return name(symbol);
  }
  class KeyOverlay {
    constructor(bounds = () => null) {
      this.bounds = bounds;
      this.element = document.createElement('div');
      this.element.className = 'relay-key-overlay';
      this.element.setAttribute('aria-label', 'Input queued for remote desktop');
      Object.assign(this.element.style, {position: 'fixed', left: '12px', bottom: '12px',
        zIndex: '7', pointerEvents: 'none', padding: '7px 10px', borderRadius: '6px',
        background: '#111c', color: '#fff', font: '13px/1.5 monospace', whiteSpace: 'pre',
        maxWidth: 'calc(100vw - 72px)', overflow: 'hidden'});
      this.history = [];
      globalThis.RelayOverlayStack.add(this.element, 4);
      this.position();
    }
    position() {
      globalThis.RelayOverlayStack.position(this.bounds());
    }
    record(symbol, down, held, mac = false) {
      const prefix = modifiers.filter(([, ...keys]) =>
        !keys.includes(symbol) && keys.some(key => held.has(key))).map(([label]) => label);
      const label = [...prefix, name(symbol)].join('+');
      let target = '';
      if (mac) {
        const macPrefix = macModifiers.filter(([, ...keys]) =>
          !keys.includes(symbol) && keys.some(key => held.has(key))).map(([label]) => label);
        let key = macName(symbol);
        if (macPrefix.length && /^[a-z]$/.test(key)) key = key.toUpperCase();
        target = ' → Mac ' + macPrefix.join('') + key;
      }
      this.append((down ? '↓ ' : '↑ ') + label + target + '  0x' + symbol.toString(16).padStart(4, '0'));
    }
    pointer(changed, buttons, x, y, mac = false) {
      for (const [mask, name] of [[1, 'Left'], [2, 'Middle'], [4, 'Right']]) {
        if (!(changed & mask)) continue;
        this.append(`${buttons & mask ? '↓' : '↑'} ${name} mouse → ${mac ? 'Mac' : 'remote'} ${name.toLowerCase()} button · queued (${x}, ${y})`);
      }
    }
    append(line) {
      this.history.push(line);
      if (this.history.length > 6) this.history.shift();
      this.element.textContent = this.history.join('\n');
      this.position();
    }
    close() { this.history = []; this.element.remove(); }
  }
  window.RelayKeyOverlay = KeyOverlay;
})();
