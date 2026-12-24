export const nativeRdpAvailable = false;
export class JavascriptRdp {
  constructor() {
    throw Error('Native RDP is available on Linux and macOS');
  }
}

export class JavascriptRdpProbe { constructor() { throw Error('JavaScript RDP is unavailable on this platform'); } }
