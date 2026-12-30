import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { openLocal, sealLocal } from './message-keys.ts'
import { replaceFile, sharedDir } from './shared-folder.ts'
import type { SyncMemory } from './sync-client.ts'
import { plainUuid } from './sync-crypto.ts'

/**
 * Sync-Codes und letzter gemeinsamer Stand, verschlüsselt mit dem Geräteschlüssel. Launcher und Mod teilen sich beides:
 * Ist der Launcher zu, macht die Mod genau dort weiter (sync/SyncStore.java).
 */
interface Codes { server: string; codes: Record<string, string> }

function load<T>(name: string): T | null {
  try {
    return JSON.parse(openLocal(name, readFileSync(join(sharedDir(), 'keys', `${name}.box`), 'utf8'))) as T
  } catch {
    // Fehlt oder ist nicht lesbar: dann beginnt der Abgleich wie auf einem neuen PC.
    return null
  }
}

const save = (name: string, value: unknown): void => replaceFile(join(sharedDir(), 'keys', `${name}.box`), sealLocal(name, JSON.stringify(value)), 0o600)

export const loadSyncCode = (uuid: string): string | null => load<Codes>('codes')?.codes[plainUuid(uuid)] ?? null

/** server merkt sich die Mod, damit die Adresse nur im Launcher steht. */
export function saveSyncCode(uuid: string, code: string | null, server: string): void {
  const codes = { ...load<Codes>('codes')?.codes }
  if (code) codes[plainUuid(uuid)] = code
  else delete codes[plainUuid(uuid)]
  save('codes', { server, codes } satisfies Codes)
}

export const loadSyncState = (): SyncMemory | null => load<SyncMemory>('state')
export const saveSyncState = (memory: SyncMemory | null): void => save('state', memory)
