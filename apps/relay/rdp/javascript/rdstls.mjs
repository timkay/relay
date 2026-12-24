// MS-RDPBCGR 2.2.17: the trusted broker supplies a target certificate and one-time
// encrypted password. Authenticate only after the target's TLS certificate
// matches that exact certificate, never by weakening the saved broker pin.
// https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-rdpbcgr/d0c153e4-2727-4f9f-a149-765b7dc52c31
import {concatenate} from './credssp.mjs';
import {utf16} from './ntlm.mjs';
import {clearRedirectionCredentials} from './redirection.mjs';

export function verifyRedirectionCertificate(redirection, rawDER) {
  const certificate = redirection?.certificate;
  if (!(certificate instanceof Uint8Array) || !certificate.length || !(rawDER instanceof Uint8Array) ||
      certificate.length !== rawDER.length || certificate.some((byte, index) => byte !== rawDER[index]))
    throw Error('RDP redirected server certificate does not match the authenticated broker');
  return true;
}

function uint16(value) { return new Uint8Array([value & 255, value >>> 8]); }
function sized(bytes) {
  if (bytes.length > 65535) throw Error('Oversized RDSTLS authentication field');
  return concatenate(uint16(bytes.length), bytes);
}
const resultMessages = {
  5:'Access denied', 0x52e:'The redirected login was rejected',
  0x530:'Account sign-in hours are restricted', 0x532:'Password expired',
  0x533:'Account disabled', 0x773:'Password must be changed', 0x775:'Account locked',
};

export class RdstlsAuthentication {
  constructor(redirection) {
    if (!redirection?.encryptedPassword || !redirection.password?.length || !redirection.guid?.length ||
        !redirection.username || !redirection.certificate?.length)
      throw Error('RDP broker did not provide supported RDSTLS credentials');
    this.redirection = redirection;
    this.pending = new Uint8Array();
    this.state = 'capabilities';
  }
  receive(input) {
    if (!(input instanceof Uint8Array) || this.state === 'closed' || this.state === 'complete')
      throw Error('Unexpected RDSTLS authentication data');
    const required = this.state === 'capabilities' ? 8 : 10;
    const count = Math.min(required - this.pending.length, input.length);
    const pending = concatenate(this.pending, input.subarray(0, count));
    this.pending.fill(0);
    this.pending = pending;
    if (pending.length < required) return null;
    const view = new DataView(pending.buffer);
    const capabilities = this.state === 'capabilities';
    if (view.getUint16(0, true) !== 1 || view.getUint16(2, true) !== (capabilities ? 1 : 4) ||
        view.getUint16(4, true) !== 1) throw Error('Invalid RDSTLS authentication header');
    if (capabilities) {
      if (!(view.getUint16(6, true) & 1) || count !== input.length)
        throw Error('Unsupported RDSTLS capabilities');
      const redirect = this.redirection;
      const bytes = concatenate(uint16(1), uint16(2), uint16(1), sized(redirect.guid),
        sized(utf16(redirect.username + '\0')), sized(utf16(redirect.domain + '\0')), sized(redirect.password));
      if (bytes.length > 65535) { bytes.fill(0); throw Error('Oversized RDSTLS authentication request'); }
      clearRedirectionCredentials(redirect);
      this.pending.fill(0);
      this.pending = new Uint8Array();
      this.state = 'result';
      // Caller must clear this request once the TLS write has copied it.
      return {bytes};
    }
    const result = view.getUint32(6, true);
    this.pending.fill(0);
    this.pending = new Uint8Array();
    this.state = 'complete';
    if (result) throw Object.assign(Error('RDSTLS: ' + (resultMessages[result] || 'Authentication failed') +
      ' (0x' + result.toString(16) + ')'), {rdstlsResult:result});
    return {authenticated:true, remainder:input.slice(count)};
  }
  close() {
    clearRedirectionCredentials(this.redirection);
    this.pending.fill(0);
    this.pending = new Uint8Array();
    this.state = 'closed';
  }
}
