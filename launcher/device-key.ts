import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { dirname, join } from 'node:path'
import { sharedDir } from './shared-folder.ts'

/**
 * Schlüssel dieses PCs, mit dem alle anderen geheimen Schlüssel auf der Festplatte verschlüsselt sind. Dieselbe Datei nutzt
 * NaviraCORE (crypto/DeviceKey.java). Sie wird nie abgeglichen und ein beschädigter Schlüssel nie still ersetzt.
 */
export function deviceKey(): Buffer {
  const file = join(sharedDir(), 'keys', 'device.key')
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    if (process.platform !== 'win32') chmodSync(dirname(file), 0o700)
    writeFileSync(file, randomBytes(32).toString('base64'), { flag: 'wx', mode: 0o600 })
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
  }
  for (let attempt = 0; attempt < 20; attempt++) {
    const text = readFileSync(file, 'utf8').trim()
    if (text.length === 44) return Buffer.from(text, 'base64')
    // Ein Spiel schreibt ihn vielleicht gerade.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25)
  }
  throw new Error(`Der Geräteschlüssel ist beschädigt: ${file}`)
}
