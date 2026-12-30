/**
 * unavailable = im Launcher ist noch kein Sync-Server eingetragen, setup = auf diesem PC fehlt der Sync-Code,
 * wrongCode = der Stand auf dem Server gehört zu einem anderen Code
 */
export type SyncStatus = 'off' | 'unavailable' | 'setup' | 'connecting' | 'ready' | 'failed' | 'wrongCode'

export interface SyncState {
  status: SyncStatus
  /** Auf dem Server liegt schon ein Stand. */
  remote: boolean
  /** Zeitpunkt des letzten Abgleichs */
  last: number | null
}
