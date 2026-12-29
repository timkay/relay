// Small known-answer checks for the JNI/JCA boundary, run by the helper probe.
// These exercise byte-array conversion and algorithm configuration on Android.
export async function checkCrypto(crypto) {
  const hex = bytes => Array.from(bytes, value => value.toString(16).padStart(2,'0')).join('');
  const ascii = text => Uint8Array.from(text, value => value.charCodeAt(0));
  const requireHex = (actual, expected, label) => {
    if (hex(actual) !== expected) throw Error(label + ' known-answer check failed');
  };
  requireHex(await crypto.hash('SHA-256',ascii('abc')),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad','SHA-256');
  requireHex(await crypto.pbkdf2(ascii('password'),ascii('salt'),1,20,'SHA-1'),
    '0c60c80f961f0e71f3a9b524af6012062fe037a6','PBKDF2');
  const key = new Uint8Array(16), iv = new Uint8Array(16), plain = new Uint8Array(16);
  const encrypted = await crypto.aesCbcEncrypt(key,iv,plain);
  requireHex(encrypted,'66e94bd4ef8a2c3b884cfa59ca342b2e','AES-CBC');
  requireHex(await crypto.aesCbcDecrypt(key,iv,encrypted),'00000000000000000000000000000000','AES-CBC decrypt');
  const identity = await crypto.createRsaIdentity();
  try { if (identity.publicKey.length < 256) throw Error('RSA public key is incomplete'); }
  finally { identity.close?.(); }
}
