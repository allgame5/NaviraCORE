import { createHash, hkdfSync, randomInt } from 'node:crypto'
import { open, seal } from './cipher.ts'

/** Ohne I, O, 0 und 1, damit sich niemand vertippt. 32 Zeichen, also 5 Bit je Stelle. */
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const SECRET = 24
const GROUP = 5

const checkLetter = (secret: string): string => LETTERS[createHash('sha256').update(`navira sync code|${secret}`).digest()[0]! % 32]!

/** 120 Bit Zufall und eine Prüfstelle. So lang, dass auch der Betreiber des Servers ihn nicht durchprobieren kann. */
export function newSyncCode(): string {
  const secret = Array.from({ length: SECRET }, () => LETTERS[randomInt(32)]).join('')
  return secret + checkLetter(secret)
}

/** Nimmt den Code mit oder ohne Striche an. null, wenn er vertippt ist. */
export function parseSyncCode(input: string): string | null {
  const code = String(input).toUpperCase().replace(/[^A-Z0-9]/g, '')
  const secret = code.slice(0, SECRET)
  return code.length === SECRET + 1 && [...code].every((c) => LETTERS.includes(c)) && checkLetter(secret) === code[SECRET] ? code : null
}

export const formatSyncCode = (code: string): string => code.match(new RegExp(`.{1,${GROUP}}`, 'g'))!.join('-')

const derive = (code: string, uuid: string, purpose: string, bytes: number): Buffer =>
  Buffer.from(hkdfSync('sha256', code, Buffer.alloc(32), `navira sync v1|${purpose}|${uuid}`, bytes))

export interface SyncKey {
  /** Kennung des Schlüssels für den Server. Sie verrät nichts über den Schlüssel selbst. */
  kid: string
  seal(rev: number, plain: string): Buffer
  open(rev: number, box: Uint8Array): string
}

export const plainUuid = (uuid: string): string => uuid.replaceAll('-', '').toLowerCase()

/** Die Nummer des Stands ist mitgesichert: Der Server kann keinen alten Stand als neuen ausgeben. Gegenstück: SyncKey.java */
export function syncKey(code: string, account: string): SyncKey {
  const uuid = plainUuid(account)
  const key = derive(code, uuid, 'key', 32)
  const aad = (rev: number): string => `navira sync v1|${uuid}|${rev}`
  return {
    kid: derive(code, uuid, 'id', 16).toString('hex'),
    seal: (rev, plain) => seal(key, aad(rev), Buffer.from(plain)),
    open: (rev, box) => open(key, aad(rev), box).toString('utf8')
  }
}
