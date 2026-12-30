import { createHash, X509Certificate } from 'node:crypto'
import { request as http, type IncomingMessage } from 'node:http'
import { request as https } from 'node:https'
import type { TLSSocket } from 'node:tls'

const REQUEST_MS = 20_000
/** Der Server meldet sich alle 25 Sekunden. Bleibt das aus, ist die Verbindung tot. */
const SILENT_MS = 70_000

export interface Reply { status: number; headers: IncomingMessage['headers']; body: Buffer }

/** Adresse „host:port#fingerabdruck“, wie sie der Server beim Start anzeigt. Ohne Fingerabdruck geht nur der eigene PC. */
export class SyncServer {
  readonly #host: string
  readonly #port: number
  readonly pin: string

  constructor(address: string) {
    const m = /^([\w.-]+):(\d{1,5})(?:#([\w-]{43}))?$/.exec(address.trim())
    if (!m) throw new Error('Ungültige Adresse des Sync-Servers')
    this.#host = m[1]!
    this.#port = Number(m[2])
    this.pin = m[3] ?? ''
    if (!this.pin && !['localhost', '127.0.0.1'].includes(this.#host)) throw new Error('In der Adresse des Sync-Servers fehlt der Fingerabdruck')
  }

  #open(method: string, path: string, headers: Record<string, string>, body: Uint8Array | undefined, signal: AbortSignal): Promise<IncomingMessage> {
    return new Promise((resolve, reject) => {
      const options = {
        host: this.#host, port: this.#port, method, path, signal, agent: false as const,
        headers: { ...headers, 'content-length': String(body?.length ?? 0) }
      }
      const req = this.pin
        // Das Zertifikat ist selbst erstellt. Statt einer Zertifizierungsstelle zählt genau dieser eine Schlüssel.
        ? https({ ...options, rejectUnauthorized: false, minVersion: 'TLSv1.3' }, resolve)
        : http(options, resolve)
      req.on('error', reject)
      const send = (): void => void req.end(body)
      if (!this.pin) return send()
      req.on('socket', (socket) => socket.once('secureConnect', () => {
        const cert = (socket as TLSSocket).getPeerX509Certificate()
        // Erst nach der Prüfung geht etwas hinaus, auch keine Kopfzeilen.
        if (cert && fingerprint(cert) === this.pin) send()
        else req.destroy(new Error('Der Sync-Server hat einen anderen Schlüssel als erwartet'))
      }))
    })
  }

  async request(method: string, path: string, headers: Record<string, string> = {}, body?: Uint8Array): Promise<Reply> {
    const res = await this.#open(method, path, headers, body, AbortSignal.timeout(REQUEST_MS))
    const chunks: Buffer[] = []
    for await (const c of res) chunks.push(c as Buffer)
    return { status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }
  }

  /** Hört zu, bis die Verbindung endet. Der Server schickt eine JSON-Zeile, sobald ein anderer PC etwas geändert hat. */
  async listen(token: string, signal: AbortSignal, onMessage: (o: Record<string, unknown>) => void): Promise<void> {
    const res = await this.#open('GET', '/events', { authorization: `Bearer ${token}` }, undefined, signal)
    if (res.statusCode !== 200) {
      res.resume()
      throw new Error(`Sync-Server: ${res.statusCode}`)
    }
    let buffer = ''
    res.setEncoding('utf8')
    res.setTimeout(SILENT_MS, () => res.destroy(new Error('Sync-Server antwortet nicht mehr')))
    for await (const chunk of res) {
      const lines = (buffer + String(chunk)).split('\n')
      buffer = lines.pop()!
      for (const line of lines) if (line) onMessage(JSON.parse(line) as Record<string, unknown>)
    }
  }
}

export const fingerprint = (cert: X509Certificate): string =>
  createHash('sha256').update(cert.publicKey.export({ type: 'spki', format: 'der' })).digest('base64url')

/** Muss exakt so auch im Server stehen (app.js). Der Fingerabdruck bindet die Anmeldung an genau diesen Server. */
export const loginHash = (nonce: string, pin: string): string => createHash('sha1').update(`naviracore|${nonce}|${pin}`).digest('hex')
