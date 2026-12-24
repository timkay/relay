// Apple's RFB server reconstructs printable keys from the requested character.
// Sending plain "b" clears Option, even when the modifier is held. Send the
// character produced by Option on the Mac's U.S. input source instead.
(() => {
  const option = new Map();
  function row(keys, characters) {
    [...keys].forEach((key, index) => option.set(key, [...characters][index]));
  }
  row('abcdefghijklmnopqrstuvwxyz', 'å∫ç∂´ƒ©˙ˆ∆˚¬µ˜øπœ®ß†¨√∑≈¥Ω');
  row('ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'ÅıÇÎ´Ï˝ÓˆÔÒÂ˜Ø∏Œ‰Íˇ¨◊„˛Á¸');
  row('1234567890', '¡™£¢∞§¶•ªº');
  row('!@#$%^&*()', '⁄€‹›ﬁﬂ‡°·‚');
  row('-=[]\\;\',./` ', '–≠“‘«…æ≤≥÷` ');
  row('_+{}|:"<>?~', '—±”’»ÚÆ¯˘¿`');

  window.RelayApple.Keyboard = class {
    constructor() { this.held = new Map(); }
    translate(symbol, down) {
      if (this.held.has(symbol)) {
        const translated = this.held.get(symbol);
        if (!down) this.held.delete(symbol);
        return translated;
      }
      let translated = symbol;
      if (symbol === 0xffe9) translated = 0xffe7;
      else if (symbol === 0xffea) translated = 0xffe8;
      else if (symbol >= 32 && symbol <= 126 &&
          [...this.held.values()].some(key => key === 0xffe7 || key === 0xffe8)) {
        const character = option.get(String.fromCodePoint(symbol));
        if (character) {
          const point = character.codePointAt(0);
          translated = point <= 255 ? point : 0x01000000 | point;
        }
      }
      if (down) this.held.set(symbol, translated);
      return translated;
    }
    clear() { this.held.clear(); }
  };
})();
