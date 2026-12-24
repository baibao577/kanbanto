/**
 * New ids are UUIDv7: 128 bits (no realistic chance of two tasks sharing an id), and they start with the
 * creation time, so they sort by age and index well in a database. Ones made in the same millisecond keep their
 * order too, by a count (`seq`, 12 bits) after the time; the other 62 bits are random.
 * Older boards keep their shorter ids; ids are opaque strings everywhere.
 */
export function uuidv7(now = Date.now(), seq?: number): string {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  // 48-bit big-endian millisecond timestamp
  for (let i = 0; i < 6; i++) bytes[i] = Math.floor(now / 2 ** (8 * (5 - i))) & 0xff
  if (seq !== undefined) {
    bytes[6] = seq >> 8
    bytes[7] = seq & 0xff
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x70 // version 7
  bytes[8] = (bytes[8] & 0x3f) | 0x80 // RFC 4122 variant
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

let last = 0
let seq = 0

export function newId(): string {
  const now = Date.now()
  // (Past 4,096 in one millisecond the order is left to chance; a new millisecond starts the count again.)
  seq = now === last ? Math.min(seq + 1, 0xfff) : 0
  last = now
  return uuidv7(now, seq)
}
