// Apple's RSA1/SRP authentication, security type 33. Protocol field definitions:
// github.com/renegadelink/iShareScreen/blob/main/docs/apple_vnc_rfc.md §4.2.4.
// Password hashing and public-key parsing use the WebView's Web Crypto API.
(() => {
  const {text, join, number, field, Fields} = window.RelayApple;
  const random = length => crypto.getRandomValues(new Uint8Array(length));
  const hash = async (algorithm, ...parts) => new Uint8Array(await crypto.subtle.digest(algorithm, join(...parts)));
  function integer(bytes) {
    let value = 0n;
    for (const byte of bytes) value = value << 8n | BigInt(byte);
    return value;
  }
  function padded(value, length) {
    const bytes = new Uint8Array(length);
    for (let index = length - 1; index >= 0; index--) { bytes[index] = Number(value & 255n); value >>= 8n; }
    if (value) throw Error('Apple integer exceeds field width');
    return bytes;
  }
  function power(base, exponent, modulus) {
    let result = 1n;
    base = (base % modulus + modulus) % modulus;
    while (exponent) {
      if (exponent & 1n) result = result * base % modulus;
      base = base * base % modulus; exponent >>= 1n;
    }
    return result;
  }
  function equal(left, right) {
    if (left.length !== right.length) return false;
    let difference = 0;
    for (let index = 0; index < left.length; index++) difference |= left[index] ^ right[index];
    return difference === 0;
  }
  // RFC 5054, Appendix A, group 5. Accept only this established SRP group,
  // rather than allowing a peer to supply a weak modulus or generator.
  const GROUP = BigInt('0x' + `
    FFFFFFFF FFFFFFFF C90FDAA2 2168C234 C4C6628B 80DC1CD1 29024E08
    8A67CC74 020BBEA6 3B139B22 514A0879 8E3404DD EF9519B3 CD3A431B
    302B0A6D F25F1437 4FE1356D 6D51C245 E485B576 625E7EC6 F44C42E9
    A637ED6B 0BFF5CB6 F406B7ED EE386BFB 5A899FA5 AE9F2411 7C4B1FE6
    49286651 ECE45B3D C2007CB8 A163BF05 98DA4836 1C55D39A 69163FA8
    FD24CF5F 83655D23 DCA3AD96 1C62F356 208552BB 9ED52907 7096966D
    670C354E 4ABC9804 F1746C08 CA18217C 32905E46 2E36CE3B E39E772C
    180E8603 9B2783A2 EC07A28F B5C55DF0 6F4C52C9 DE2BCBF6 95581718
    3995497C EA956AE5 15D22618 98FA0510 15728E5A 8AAAC42D AD33170D
    04507A33 A85521AB DF1CBA64 ECFB8504 58DBEF0A 8AEA7157 5D060C7D
    B3970F85 A6E1E4C7 ABF5AE8C DB0933D7 1E8C94E0 4A25619D CEE3D226
    1AD2EE6B F12FFA06 D98A0864 D8760273 3EC86A64 521F2B18 177B200C
    BBE11757 7A615D6C 770988C0 BAD946E2 08E24FA0 74E5AB31 43DB5BFC
    E0FD108E 4B82D120 A9210801 1A723C12 A787E6D7 88719A10 BDBA5B26
    99C32718 6AF4E23C 1A946834 B6150BDA 2583E9CA 2AD44CE8 DBBBC2DB
    04DE8EF9 2E8EFC14 1FBECAA6 287C5947 4E6BC05D 99B2964F A090C3A2
    233BA186 515BE7ED 1F612970 CEE2D7AF B81BDD76 2170481C D0069127
    D5B05AA9 93B4EA98 8D8FDDC1 86FFB7DC 90A6C08F 4DF435C9 34063199
    FFFFFFFF FFFFFFFF`.replace(/\s/g, ''));
  function envelope(body, bodyLength, totalLength = body.length + 10) {
    const message = new Uint8Array(totalLength);
    message.set(join(number(0x0100, 2), text('RSA1'), number(2, 2), number(bodyLength, 2), body));
    return field(message, 4);
  }
  class AuthenticationRejected extends Error {}
  function proofFields(bytes, phase) {
    // Screen Sharing sends an empty type-2 envelope when it rejects the client proof.
    if (phase === 'proof' && bytes.length === 6 && equal(bytes, Uint8Array.of(0, 0, 0, 2, 0, 0)))
      throw Error('The Mac rejected the login. Check the Mac account and password.');
    if (bytes.length < 10) throw Error(`Apple SRP ${phase} is too short (${bytes.length} bytes)`);
    const frame = new Fields(bytes);
    // The live RSA1 reply has a two-byte status, two-byte auth type, a
    // two-byte envelope length and a four-byte inner length. The challenge
    // body then begins with its control byte; the final body begins with M2.
    const status = frame.number(2), type = frame.number(2);
    const envelopeLength = frame.number(2), length = frame.number(4);
    if (status !== 0) throw new AuthenticationRejected(phase === 'proof'
      ? 'The password was not accepted. Check the remote sharing password.'
      : 'The username or password was not accepted. Check the remote sharing login.');
    if (type !== 2 || envelopeLength !== length + 4 || length > frame.remaining) {
      // Header sizes identify framing differences without logging credentials,
      // salts, public values, or password proofs from the authentication body.
      throw Error(`Invalid Apple SRP ${phase} envelope: status ${status}, type ${type}, envelope ${envelopeLength}, payload ${length}, available ${frame.remaining}`);
    }
    return new Fields(frame.take(length));
  }
  async function encryptIdentity(keyBytes, username) {
    // Web Crypto parses SPKI; RSA-OAEP is only its import/export container here.
    // Apple's wire requires RSAES-PKCS1-v1_5, formed explicitly below.
    const key = await crypto.subtle.importKey('spki', keyBytes, {name: 'RSA-OAEP', hash: 'SHA-256'}, true, ['encrypt']);
    const jwk = await crypto.subtle.exportKey('jwk', key);
    const decode = value => Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0));
    const modulus = decode(jwk.n), exponent = integer(decode(jwk.e));
    if (modulus.length !== 256 || exponent !== 65537n) throw Error('Unsupported Apple RSA key');
    const identity = field(join(field(text(username), 4), number(0, 2), number(0, 1)), 4);
    if (identity.length > modulus.length - 11) throw Error('Mac account name is too long');
    const block = random(modulus.length);
    block[0] = 0; block[1] = 2;
    const separator = block.length - identity.length - 1;
    for (let index = 2; index < separator; index++) while (!block[index]) block[index] = random(1)[0];
    block[separator] = 0; block.set(identity, separator + 1);
    return padded(power(integer(block), exponent, integer(modulus)), modulus.length);
  }
  async function authenticate({stream, send, username, password, progress, log}) {
    if (!crypto?.subtle) throw Error('Apple connections require Web Crypto in this WebView');
    if (!username || !password) throw Error('Enter the Mac account name and password');
    send(join(number(33, 1), number(10, 4), number(0x0100, 2), text('RSA1'), number(0, 4)));
    async function readResponse(phase, decode) {
      const bytes = await stream.frame();
      try { return await decode(bytes); }
      catch (error) {
        if (!(error instanceof AuthenticationRejected) && log) {
          // Preserve every received byte in order, within the per-entry log limit.
          for (let offset = 0; offset < bytes.length; offset += 256) {
            const hex = Array.from(bytes.subarray(offset, offset + 256), byte => byte.toString(16).padStart(2, '0')).join(' ');
            log({event:'apple-auth-response-error', reason:`${phase} reply, ${bytes.length} bytes, offset ${offset}: ${hex}`});
          }
        }
        throw error;
      }
    }
    const identity = await readResponse('RSA key', bytes => {
      const response = new Fields(bytes);
      response.take(2);
      const publicKey = response.field(4);
      if (publicKey.length > 1024) throw Error('Invalid Apple RSA public key');
      return encryptIdentity(publicKey, username);
    });
    progress('apple-rsa-key');
    send(envelope(join(identity, new Uint8Array(384)), identity.length));

    const {N, B, salt, iterations, options} = await readResponse('SRP challenge', bytes => {
      const challenge = proofFields(bytes, 'challenge');
      if (challenge.number(1) !== 0) throw Error('Unsupported Apple SRP challenge control');
      const modulus = challenge.field(2), generator = challenge.field(2), salt = challenge.field(1);
      const serverPublic = challenge.field(2), iterations = challenge.number(8), options = challenge.field(2);
      const N = integer(modulus), B = integer(serverPublic);
      if (N !== GROUP || integer(generator) !== 5n || B <= 0n || B >= N) throw Error('Unsupported or invalid Apple SRP group');
      if (!salt.length || salt.length > 64 || iterations < 1n || iterations > 1000000n) throw Error('Invalid Apple password derivation parameters');
      const optionText = new TextDecoder().decode(options);
      if (!optionText.split(',').includes('mda=SHA-512') || !optionText.split(',').includes('kdf=SALTED-SHA512-PBKDF2')) throw Error('Unsupported Apple password derivation');
      return {N, B, salt, iterations, options};
    });
    progress('apple-srp-challenge');
    const prime = padded(N, 512), g = padded(5n, 512), publicB = padded(B, 512);
    const passwordBytes = text(password);
    const passwordKey = await crypto.subtle.importKey('raw', passwordBytes, 'PBKDF2', false, ['deriveBits']);
    passwordBytes.fill(0); password = '';
    const expanded = new Uint8Array(await crypto.subtle.deriveBits({name: 'PBKDF2', hash: 'SHA-512', salt, iterations: Number(iterations)}, passwordKey, 1024));
    const x = integer(await hash('SHA-512', salt, await hash('SHA-512', text(':'), expanded)));
    expanded.fill(0);
    const secret = integer(random(64)) + 1n;
    const A = padded(power(5n, secret, N), 512);
    const k = integer(await hash('SHA-512', prime, g));
    const u = integer(await hash('SHA-512', A, publicB));
    if (!u) throw Error('Invalid Apple SRP scrambling parameter');
    const shared = padded(power(B - k * power(5n, x, N), secret + u * x, N), 512);
    const sessionKey = await hash('SHA-512', shared);
    shared.fill(0);
    const primeHash = await hash('SHA-512', prime), generatorHash = await hash('SHA-512', g);
    for (let index = 0; index < primeHash.length; index++) primeHash[index] ^= generatorHash[index];
    const clientProof = await hash('SHA-512', primeHash, await hash('SHA-512', new Uint8Array(0)), salt, A, publicB, sessionKey);
    const expectedProof = await hash('SHA-512', A, clientProof, sessionKey);
    const inner = join(field(A, 2), field(clientProof, 1), field(options, 2), field(random(16), 1));
    send(envelope(join(number(0, 2), field(inner, 2)), inner.length + 4, 1076));
    progress('apple-srp-proof');
    const status = await readResponse('SRP proof', bytes => {
      const final = proofFields(bytes, 'proof');
      const serverProof = final.field(1);
      if (!equal(serverProof, expectedProof)) throw Error('Mac authentication failed: server proof did not match');
      final.field(1); final.field(2);
      return final.number(4);
    });
    if (status !== 0 || await stream.number(4) !== 0) throw Error('The username or password was not accepted. Check the remote sharing login.');
    const wrapKey = (await hash('SHA-256', sessionKey)).slice(0, 16);
    sessionKey.fill(0); expectedProof.fill(0);
    return wrapKey;
  }
  Object.assign(window.RelayApple, {authenticate, random, hash, equal});
})();
