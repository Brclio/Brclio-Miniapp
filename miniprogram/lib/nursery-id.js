'use strict';

// The released account-sync protocol stores decimal strings of at most 20 digits.
// Encode all 66 bits of an 11-character media ID losslessly above the original
// catalog's ID range. Older clients retain unknown numeric favorites on edit.
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const BASE = 10000000000;
const OFFSET = 1000000000;
function validSssId(id) {
  return typeof id === 'string' && /^sss-[A-Za-z0-9_-]{11}$/.test(id);
}
function toStoredFavorite(id) {
  if (!validSssId(id)) return id;
  let high = 0, low = 0;
  for (const char of id.slice(4)) {
    const next = low * 64 + ALPHABET.indexOf(char);
    high = high * 64 + Math.floor(next / BASE);
    low = next % BASE;
  }
  return String(high + OFFSET) + String(low).padStart(10, '0');
}
function fromStoredFavorite(id) {
  if (typeof id !== 'string' || !/^[1-9]\d{19}$/.test(id)) return id;
  let high = Number(id.slice(0, 10)) - OFFSET, low = Number(id.slice(10)), key = '';
  for (let i = 0; i < 11; i++) {
    const next = (high % 64) * BASE + low;
    key = ALPHABET[next % 64] + key;
    high = Math.floor(high / 64);
    low = Math.floor(next / 64);
  }
  return high || low ? id : 'sss-' + key;
}
module.exports = { validSssId, toStoredFavorite, fromStoredFavorite };
