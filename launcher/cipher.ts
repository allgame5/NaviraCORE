import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

/** AES-256-GCM wie in der Mod (crypto/Crypto.java): 12 Byte Startwert, Inhalt, 16 Byte Prüfsumme */
export function seal(key: Uint8Array, info: string, plain: Uint8Array): Buffer {
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, nonce).setAAD(Buffer.from(info))
  return Buffer.concat([nonce, cipher.update(plain), cipher.final(), cipher.getAuthTag()])
}

export function open(key: Uint8Array, info: string, sealed: Uint8Array): Buffer {
  const data = Buffer.from(sealed)
  if (data.length < 28) throw new Error('zu kurz')
  const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12)).setAAD(Buffer.from(info)).setAuthTag(data.subarray(-16))
  return Buffer.concat([decipher.update(data.subarray(12, -16)), decipher.final()])
}
