/**
 * Device identity and the wire envelope.
 *
 * The transport is deliberately dumb: a relay only sees `from`, `to`, a random
 * id and an opaque ciphertext. Everything that names a workspace, a session, a
 * prompt, or a file lives inside AES-256-GCM. Pairing derives the per-peer key
 * from X25519 and a short one-time code, so a relay operator cannot read or
 * forge traffic even if it stores every frame.
 */

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto'

const ENVELOPE_VERSION = 1
const HKDF_INFO = Buffer.from('dsh-device-bridge/v1')

/** Generate the long-lived X25519 identity for this installation. */
export function generateIdentity(now = Date.now()) {
  const { publicKey, privateKey } = generateKeyPairSync('x25519')
  const pub = publicKey.export({ format: 'jwk' })
  const priv = privateKey.export({ format: 'jwk' })
  const publicKeyRaw = Buffer.from(pub.x, 'base64url')
  const deviceId = 'dev_' + createHash('sha256').update(publicKeyRaw).digest('hex').slice(0, 24)
  return {
    id: deviceId,
    publicKey: pub.x,
    privateKey: priv.d,
    createdAt: now,
  }
}

/** Human-comparable fingerprint of a device public key. */
export function fingerprintOf(publicKeyB64u) {
  const digest = createHash('sha256').update(Buffer.from(publicKeyB64u, 'base64url')).digest('hex')
  return digest.slice(0, 32).match(/.{1,4}/g).join('-').toUpperCase()
}

function publicKeyObject(raw) {
  return createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: raw }, format: 'jwk' })
}

function privateKeyObject(raw, publicKey) {
  // Node's OKP private JWK requires both `d` and `x`.
  return createPrivateKey({ key: { kty: 'OKP', crv: 'X25519', d: raw, x: publicKey }, format: 'jwk' })
}

/** X25519 shared secret as a Buffer. */
export function sharedSecret(privateKeyB64u, publicKeyB64u, selfPublicKeyB64u) {
  return diffieHellman({
    privateKey: privateKeyObject(privateKeyB64u, selfPublicKeyB64u),
    publicKey: publicKeyObject(publicKeyB64u),
  })
}

/**
 * Derive the per-peer key. The pairing code is part of the salt: a relay that
 * never saw the code cannot derive the key even with both public keys.
 */
export function derivePairKey({ pairId, code, privateKey, publicKey, peerPublicKey }) {
  const salt = createHash('sha256').update(`${pairId}:${code}`).digest()
  const secret = sharedSecret(privateKey, peerPublicKey, publicKey)
  return Buffer.from(hkdfSync('sha256', secret, salt, HKDF_INFO, 32))
}

/** Short proof that both sides derived the same key in the same pairing. */
export function pairProof(key, role, pairId, selfId, peerId) {
  return createHmac('sha256', key).update(`${role}|${pairId}|${selfId}|${peerId}`).digest('base64url')
}

export function safeEqual(a, b) {
  const left = Buffer.from(String(a))
  const right = Buffer.from(String(b))
  return left.length === right.length && timingSafeEqual(left, right)
}

/** Relay-visible lookup hash for a 6-digit pairing code. */
export function codeHash(code) {
  return createHash('sha256').update(`dsh-device-bridge-pair:${code}`).digest('base64url')
}

/**
 * Encrypt one JSON body into an envelope. `key` is the 32-byte per-peer key.
 */
export function sealEnvelope({ from, to, key, body }) {
  const id = randomUUID()
  const ts = Date.now()
  const iv = randomBytes(12)
  const aad = Buffer.from(`${ENVELOPE_VERSION}|${from}|${to}|${id}|${ts}`)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(aad)
  const data = Buffer.concat([cipher.update(JSON.stringify(body), 'utf8'), cipher.final()])
  return {
    v: ENVELOPE_VERSION,
    id,
    from,
    to,
    ts,
    iv: iv.toString('base64url'),
    data: data.toString('base64url'),
    tag: cipher.getAuthTag().toString('base64url'),
  }
}

/** Decrypt an envelope; throws on tampering or a wrong key. */
export function openEnvelope(envelope, key) {
  if (!envelope || envelope.v !== ENVELOPE_VERSION) throw new Error('unsupported envelope version')
  const aad = Buffer.from(`${ENVELOPE_VERSION}|${envelope.from}|${envelope.to}|${envelope.id}|${envelope.ts}`)
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.iv, 'base64url'))
  decipher.setAAD(aad)
  decipher.setAuthTag(Buffer.from(envelope.tag, 'base64url'))
  const text = Buffer.concat([
    decipher.update(Buffer.from(envelope.data, 'base64url')),
    decipher.final(),
  ]).toString('utf8')
  return JSON.parse(text)
}

export function randomId(prefix = '') {
  return prefix + randomUUID()
}

export function randomPairingCode() {
  // 12 base32 characters ≈ 60 bits: short enough to type or paste, far too
  // large for a relay-side brute force against the lookup hash.
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  const bytes = randomBytes(12)
  let out = ''
  for (const byte of bytes) out += alphabet[byte % alphabet.length]
  return out
}
