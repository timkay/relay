// FreeRDP error.h encodes the error class in the high 16 bits. Retry known
// network/startup failures, never repeated password, account or security errors.
export function rdpFailure(code, detail, connected = false, phase = '') {
  const kind = code >>> 16, reason = code & 0xffff;
  if (kind === 1 && reason === 1) {
    detail = 'The server disconnected Relay (RDP 0x1). If the remote desktop is locked, unlock it and reconnect.';
  }
  if (kind === 1 && reason === 5) {
    return Object.assign(Error('Another remote connection took over this session. Disconnect it on the other computer, then reconnect here. (RDP 0x5)'), {retryable:false});
  }
  if (kind === 1 && [2, 12].includes(reason)) {
    const context = phase ? ' during ' + phase : ' (logged off)';
    return Object.assign(Error('The server ended the RDP session' + context + '. (RDP 0x' + reason.toString(16) + ')'), {retryable:false});
  }
  if (kind === 1 && reason === 0x112f) {
    detail = 'The remote computer could not encode its display (RDP 0x112f). '
      + 'For GNOME Remote Login, try this command on the remote computer as the desktop user, then reconnect.\n'
      + 'systemctl --user restart gnome-remote-desktop-handover.service';
  }
  if (kind === 1 && reason === 0x10ea) {
    return Object.assign(Error('The server rejected the client’s RDP capabilities during graphics negotiation. (RDP 0x10ea)'), {retryable:false});
  }
  const transient = kind === 2
    ? [4, 5, 6, 7, 8, 13, 17, 28, 29].includes(reason)
    : connected;
  const authenticationRejected = !connected && kind === 2 && [9, 20, 21].includes(reason);
  return Object.assign(Error(detail), {retryable:transient, authenticationRejected});
}
