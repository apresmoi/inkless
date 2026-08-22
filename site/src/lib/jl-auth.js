// Jieli RcspAuth challenge/response, implemented from the published Bluetooth
// Core Specification (Vol 2, Part H, "Security") rather than ported from the
// vendor's ARM binary. RcspAuth is exactly the legacy pairing primitive E1,
// built on the SAFER+ block cipher (and its non-invertible sibling Ar').
//
// No dependencies, no Node APIs — safe to import straight into a page that
// talks to the printer over Web Bluetooth.

const SAFER_ROUNDS = 8;
const NUM_ROUND_KEYS = 2 * SAFER_ROUNDS + 1; // 17: two key-mixing layers per round + one output transform

function buildSaferTables() {
  const exp = new Uint8Array(256);
  const log = new Uint8Array(256);
  let value = 1;
  for (let i = 0; i < 256; i++) {
    // 45 is a primitive root mod 257, so 45^128 mod 257 == 256 — one value
    // too many for a byte. SAFER+ stores that single case as 0, which makes
    // log[0] resolve back to 128 below.
    exp[i] = value === 256 ? 0 : value;
    log[exp[i]] = i;
    value = (value * 45) % 257;
  }
  return { exp, log };
}

const { exp: EXP_TABLE, log: LOG_TABLE } = buildSaferTables();

const addByte = (a, b) => (a + b) & 0xff;
const xorByte = (a, b) => (a ^ b) & 0xff;
const applyExp = (a) => EXP_TABLE[a];
const applyLog = (a) => LOG_TABLE[a];

const repeat4x = (period4) => [...period4, ...period4, ...period4, ...period4];

// SAFER+ mixes each 16-byte block through two alternating xor/add layers
// around a nonlinear exp/log substitution, in a fixed byte-position pattern
// that repeats every 4 bytes.
const KEY_MIX_A_OPS = repeat4x([xorByte, addByte, addByte, xorByte]);
const KEY_MIX_B_OPS = repeat4x([addByte, xorByte, xorByte, addByte]);
const SBOX_OPS = repeat4x([applyExp, applyLog, applyLog, applyExp]);

// The fixed byte-shuffle SAFER+ interleaves between PHT layers within a round.
const FIXED_PERMUTATION = [8, 11, 12, 15, 2, 1, 6, 5, 10, 9, 14, 13, 0, 7, 4, 3];

function rotateLeft3(byte) {
  return ((byte << 3) | (byte >> 5)) & 0xff;
}

function applyBinaryOp(state, other, ops) {
  for (let i = 0; i < 16; i++) state[i] = ops[i](state[i], other[i]);
}

function applyUnaryOp(state, ops) {
  for (let i = 0; i < 16; i++) state[i] = ops[i](state[i]);
}

function xorInto(state, other) {
  for (let i = 0; i < 16; i++) state[i] = xorByte(state[i], other[i]);
}

function addInto(state, other) {
  for (let i = 0; i < 16; i++) state[i] = addByte(state[i], other[i]);
}

function pseudoHadamardTransform(state) {
  for (let i = 0; i < 16; i += 2) {
    const a = state[i];
    const b = state[i + 1];
    state[i] = (2 * a + b) & 0xff;
    state[i + 1] = (a + b) & 0xff;
  }
}

function permute(state) {
  const src = state.slice();
  for (let i = 0; i < 16; i++) state[i] = src[FIXED_PERMUTATION[i]];
}

// SAFER+'s nonlinear key schedule: a 17th "parity" byte is appended to the
// 16-byte key, every round key after the first is offset by a bias pulled
// from two nested exp-table lookups, and the whole 17-byte state rotates
// left 3 bits (per byte) between rounds.
function buildRoundKeys(key) {
  const state = new Uint8Array(17);
  state.set(key);
  let parity = 0;
  for (let i = 0; i < 16; i++) parity ^= key[i];
  state[16] = parity;

  const roundKeys = [];
  for (let r = 1; r <= NUM_ROUND_KEYS; r++) {
    if (r === 1) {
      roundKeys.push(state.slice(0, 16));
    } else {
      const roundKey = new Uint8Array(16);
      for (let i = 0; i < 16; i++) {
        const bias = EXP_TABLE[EXP_TABLE[(17 * r + i + 1) & 0xff]];
        roundKey[i] = (state[(r - 1 + i) % 17] + bias) & 0xff;
      }
      roundKeys.push(roundKey);
    }
    for (let i = 0; i < 17; i++) state[i] = rotateLeft3(state[i]);
  }
  return roundKeys;
}

// The core 128-bit SAFER+ block transform. `arPrime` selects the Ar'
// variant Bluetooth pairing uses: at round 3 it re-mixes the block against
// the ORIGINAL plaintext (not the running state), which is what makes Ar'
// non-invertible — Ar itself never does this.
function saferPlusEncrypt(key, plaintext, arPrime) {
  const roundKeys = buildRoundKeys(key);
  const state = Uint8Array.from(plaintext);

  for (let round = 1; round <= SAFER_ROUNDS; round++) {
    if (arPrime && round === 3) applyBinaryOp(state, plaintext, KEY_MIX_A_OPS);

    applyBinaryOp(state, roundKeys[2 * round - 2], KEY_MIX_A_OPS);
    applyUnaryOp(state, SBOX_OPS);
    applyBinaryOp(state, roundKeys[2 * round - 1], KEY_MIX_B_OPS);

    pseudoHadamardTransform(state);
    for (let i = 0; i < 3; i++) {
      permute(state);
      pseudoHadamardTransform(state);
    }
  }

  applyBinaryOp(state, roundKeys[NUM_ROUND_KEYS - 1], KEY_MIX_A_OPS);
  return state;
}

function tileToSixteen(bytes, length) {
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) out[i] = bytes[i % length];
  return out;
}

// The second Ar' pass in E1/E21 runs under a key derived from K by a fixed
// per-byte add/xor offset (spec-defined constants, alternating operation
// every byte, phase-shifted between the low and high halves) — distinct
// from K itself so the two SAFER+ passes aren't keyed identically.
const OFFSET_KEY_CONSTANTS = [233, 229, 223, 193, 179, 167, 149, 131, 233, 229, 223, 193, 179, 167, 149, 131];
const OFFSET_KEY_OPS = [
  addByte, xorByte, addByte, xorByte, addByte, xorByte, addByte, xorByte,
  xorByte, addByte, xorByte, addByte, xorByte, addByte, xorByte, addByte,
];

function deriveOffsetKey(key) {
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) out[i] = OFFSET_KEY_OPS[i](key[i], OFFSET_KEY_CONSTANTS[i]);
  return out;
}

// The shared "Hash" construction behind both E1 (authentication) and E21
// (unit-key generation): encrypt i1 under K, fold i1 and a tiled i2 back in,
// then run the non-invertible Ar' pass under the offset key.
function saferHash(key, i1, i2, i2Length) {
  const mixed = saferPlusEncrypt(key, i1, false);
  xorInto(mixed, i1);
  addInto(mixed, tileToSixteen(i2, i2Length));
  return saferPlusEncrypt(deriveOffsetKey(key), mixed, true);
}

// E1(K, RAND, BD_ADDR) -> SRES(4) || ACO(12), the standard 16-byte result.
function e1(key, rand, bdAddr) {
  return saferHash(key, rand, bdAddr, bdAddr.length);
}

// E21(RAND, BD_ADDR) -> unit key. Not used by RcspAuth (which only needs
// E1), kept alongside it because both are the same SAFER+/Ar' family and
// share every helper above.
function e21(rand, bdAddr) {
  const offsetConstant = new Uint8Array(16);
  offsetConstant[15] = 6; // encodes L=6 (the BD_ADDR length) as the spec's little-endian "L * 2^120" term
  const x = Uint8Array.from(rand);
  xorInto(x, offsetConstant);
  const y = tileToSixteen(bdAddr, bdAddr.length);
  return saferPlusEncrypt(x, y, true);
}

function bytesFromHex(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}

const JIELI_KEY = bytesFromHex("06775f87918dd423005df1d8cf0c142b");
const JIELI_BD_ADDR = bytesFromHex("112233332211");

export function jieliAuthResponse(rand) {
  if (!(rand instanceof Uint8Array) || rand.length !== 16) {
    throw new TypeError("rand must be a 16-byte Uint8Array");
  }
  return e1(JIELI_KEY, rand, JIELI_BD_ADDR);
}
