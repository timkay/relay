// Android wireless ADB pairing uses the BoringSSL SPAKE2 dialect (client role).
import nacl from '../../../js/tweetnacl/nacl.js';
import {decodeHexPairs} from '../../../js/hex.js';
import {encodeUTF8} from '../../../js/utf8.js';

const curve = nacl.lowlevel;
const identity = new Uint8Array(32);
identity[0] = 1;
const client = encodeUTF8('adb pair client\0');
const server = encodeUTF8('adb pair server\0');
// Compressed Edwards points from the first entries in BoringSSL's M/N tables.
const maskM = decodeHexPairs('5ada7e4bf6ddd9adb6626d32131c6b5c51a1e347a3478f53cfcf441b88eed12e');
const maskN = decodeHexPairs('10e3df0ae37d8e7a99b5fe74b44672103dbddcbd06af680d71329a11693bc778');

function point() {
  return [curve.gf(), curve.gf(), curve.gf(), curve.gf()];
}

function negate(p) {
  const zero = curve.gf();
  curve.Z(p[0], zero, p[0]);
  curve.Z(p[3], zero, p[3]);
  return p;
}

function negativePoint(bytes) {
  const p = point();
  if (bytes.length !== 32 || curve.unpackneg(p, bytes)) throw Error('Invalid ADB pairing point');
  return p;
}

function packed(p) {
  const bytes = new Uint8Array(32);
  curve.pack(bytes, p);
  return bytes;
}

function decodePeer(bytes) {
  const peer = negate(negativePoint(bytes));
  // Round-trip to reject unreduced y coordinates and a sign bit on x = 0.
  if (!nacl.verify(packed(peer), bytes)) throw Error('Invalid ADB pairing point');
  // Reject pure torsion. Older Android masks may include a torsion component
  // alongside a valid large-order point, which our private scalar clears.
  const multiple = peer.map(limb => limb.slice());
  for (let i = 0; i < 3; i++) curve.add(multiple, multiple);
  if (nacl.verify(packed(multiple), identity)) throw Error('Invalid ADB pairing point');
  return peer;
}

function reduced(bytes) {
  const scalar = new Uint8Array(32);
  const limbs = Float64Array.from(bytes);
  curve.modL(scalar, limbs);
  limbs.fill(0);
  return scalar;
}

function transcriptHash(fields) {
  const bytes = new Uint8Array(fields.reduce((sum, field) => sum + 8 + field.length, 0));
  let offset = 0;
  for (const field of fields) {
    // All ADB transcript fields fit in one byte. The wire length is uint64 LE.
    bytes[offset] = field.length;
    bytes.set(field, offset + 8);
    offset += 8 + field.length;
  }
  try { return nacl.hash(bytes); } finally { bytes.fill(0); }
}

// seed must be 64 fresh OS-random bytes for each pairing attempt.
export function startAdbSpake2(password, seed) {
  if (seed.length !== 64) throw Error('Invalid ADB pairing seed');
  const ephemeral = reduced(seed);
  if (nacl.verify(ephemeral, new Uint8Array(32))) throw Error('Invalid ADB pairing seed');
  const passwordHash = nacl.hash(password);
  const scalar = reduced(passwordHash);
  let carry = 0;
  for (let i = 0; i < ephemeral.length; i++) {
    const value = ephemeral[i] * 8 + carry;
    ephemeral[i] = value;
    carry = value >>> 8;
  }
  // Add multiples of the group order until the low three bits clear. Android
  // uses this adjustment to interoperate with the original unshifted scalar.
  for (const bit of [1, 2, 4]) {
    const multiplier = scalar[0] & bit;
    carry = 0;
    for (let i = 0; i < scalar.length; i++) {
      const value = scalar[i] + multiplier * curve.L[i] + carry;
      scalar[i] = value;
      carry = value >>> 8;
    }
  }
  const publicPoint = point();
  curve.scalarbase(publicPoint, ephemeral);
  const mask = point();
  curve.scalarmult(mask, negate(negativePoint(maskM)), scalar);
  curve.add(publicPoint, mask);
  const message = packed(publicPoint);
  let active = true;
  function destroy() {
    active = false;
    ephemeral.fill(0);
    passwordHash.fill(0);
    scalar.fill(0);
    for (const limb of mask) limb.fill(0);
  }
  return {
    message: message.slice(),
    destroy,
    finish(peerMessage) {
      if (!active) throw Error('ADB pairing exchange already closed');
      try {
        const peer = decodePeer(peerMessage);
        curve.scalarmult(mask, negativePoint(maskN), scalar);
        curve.add(peer, mask);
        const shared = point();
        curve.scalarmult(shared, peer, ephemeral);
        const secret = packed(shared);
        try {
          if (nacl.verify(secret, identity)) throw Error('Invalid ADB pairing point');
          return transcriptHash([client, server, message, peerMessage, secret, passwordHash]);
        } finally {
          secret.fill(0);
          for (const limb of shared) limb.fill(0);
          for (const limb of peer) limb.fill(0);
        }
      } finally { destroy(); }
    },
  };
}
