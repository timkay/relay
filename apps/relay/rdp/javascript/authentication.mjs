import {concatenate,der,fields,only,ntlmNegotiate,tsRequest} from './credssp.mjs';
import {authenticate,ascii,utf16,uint32,equal} from './ntlm.mjs';

export function certificateBinding(certificate,crypto) {
  const outer = fields(only(certificate,0x30));
  if (outer.length !== 3 || outer[0].tag !== 0x30 || outer[1].tag !== 0x30) throw Error('Invalid RDP certificate');
  const body = fields(outer[0].bytes), optionalVersion = body[0]?.tag === 0xa0 ? 1 : 0;
  const spki = body[optionalVersion + 5];
  if (spki?.tag !== 0x30) throw Error('Certificate has no SubjectPublicKeyInfo');
  const keyFields = fields(spki.bytes);
  if (keyFields.length !== 2 || keyFields[1].tag !== 3 || keyFields[1].bytes[0] !== 0)
    throw Error('Invalid certificate public key');
  const algorithms = fields(outer[1].bytes);
  if (algorithms[0]?.tag !== 6) throw Error('Certificate has no signature algorithm');
  const oid = Array.from(algorithms[0].bytes, byte => byte.toString(16).padStart(2,'0')).join('');
  // RFC 5929: weak certificate signature hashes are upgraded to SHA-256 for CBT.
  const hashes = {
    '2a864886f70d010104':'sha256', '2a864886f70d010105':'sha256',
    '2a864886f70d01010b':'sha256', '2a864886f70d01010c':'sha384', '2a864886f70d01010d':'sha512',
    '2a8648ce3d040302':'sha256', '2a8648ce3d040303':'sha384', '2a8648ce3d040304':'sha512',
  };
  if (!hashes[oid]) throw Error('Unsupported certificate signature algorithm for channel binding');
  const endpoint = concatenate(ascii('tls-server-end-point:'),crypto.hash(hashes[oid],certificate));
  const channelBinding = crypto.hash('md5',concatenate(new Uint8Array(16),uint32(endpoint.length),endpoint));
  return {publicKey:keyFields[1].bytes.slice(1),channelBinding};
}

// Event-driven authentication. The caller must pin the TLS certificate BEFORE
// constructing this object. Delegate credentials only after server proof passes.
export class CredSspAuthentication {
  constructor({certificate, username, password, host, crypto}) {
    this.crypto = crypto; this.username = username; this.password = password; this.host = host;
    this.binding = certificateBinding(certificate,crypto);
    this.negotiate = ntlmNegotiate(); this.stage = 'challenge';
  }
  start() { return tsRequest({token:this.negotiate}); }
  receive(reply) {
    if (reply.version < 5 || reply.version > 6) throw Error('Unsupported CredSSP version');
    if (this.stage === 'challenge') {
      if (!reply.token || reply.pubKeyAuth || reply.authInfo) throw Error('Unexpected CredSSP challenge fields');
      this.version = reply.version;
      const auth = authenticate({negotiate:this.negotiate, challenge:reply.token,
        username:this.username, password:this.password, host:this.host,
        channelBinding:this.binding.channelBinding, crypto:this.crypto});
      this.username = auth.username; this.domain = auth.domain; this.session = auth.session;
      this.nonce = this.crypto.random(32);
      const proof = this.crypto.hash('sha256',concatenate(ascii('CredSSP Client-To-Server Binding Hash\0'),this.nonce,this.binding.publicKey));
      this.stage = 'server-proof';
      return {bytes:tsRequest({token:auth.message,pubKeyAuth:this.session.seal(proof),nonce:this.nonce}),stage:this.stage};
    }
    if (this.stage !== 'server-proof' || reply.version !== this.version || !reply.pubKeyAuth || reply.authInfo)
      throw Error('Unexpected CredSSP server proof');
    const proof = this.session.unseal(reply.pubKeyAuth);
    const expected = this.crypto.hash('sha256',concatenate(ascii('CredSSP Server-To-Client Binding Hash\0'),this.nonce,this.binding.publicKey));
    if (!equal(proof,expected)) { this.close(); throw Error('CredSSP server-key binding failed'); }
    const credentials = der(0x30,concatenate(
      der(0xa0,der(4,utf16(this.domain))), der(0xa1,der(4,utf16(this.username))), der(0xa2,der(4,utf16(this.password)))));
    const wrapped = der(0x30,concatenate(der(0xa0,der(2,new Uint8Array([1]))),der(0xa1,der(4,credentials))));
    const bytes = tsRequest({authInfo:this.session.seal(wrapped)});
    credentials.fill(0); wrapped.fill(0); this.password = ''; this.stage = 'credentials-delegated';
    return {bytes,stage:this.stage,serverVerified:true};
  }
  close() { this.password = ''; this.session?.close(); this.nonce?.fill(0); this.stage = 'closed'; }
}
