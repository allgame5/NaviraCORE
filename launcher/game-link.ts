import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type Server, type Socket } from 'node:net'

const HELLO_MS = 5000
const MAX_LINE = 16 * 1024

export interface LinkEvents {
  /** Ein Spiel mit NaviraCORE hat sich gemeldet. */
  joined(mods: Record<string, string>): void
  /** Im Spiel haben sich Einstellungen oder Schlüssel geändert. */
  changed(): void
}

/**
 * Leitung zu NaviraCORE in laufenden Spielen, nur auf diesem PC erreichbar. Gegenstück: LauncherLink.java.
 * Jede Meldung ist eine JSON-Zeile. Schlüssel gehen nie darüber.
 */
export class GameLink {
  readonly #token = randomBytes(32).toString('hex')
  readonly #events: LinkEvents
  #server: Server | null = null
  #port = 0

  constructor(events: LinkEvents) {
    this.#events = events
  }

  async start(): Promise<void> {
    const server = createServer((socket) => this.#serve(socket))
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
    server.unref()
    this.#server = server
    this.#port = (server.address() as { port: number }).port
  }

  stop = (): void => void this.#server?.close()

  /** Als Umgebungsvariable, denn Startargumente können andere Benutzer des PCs sehen. */
  get env(): Record<string, string> {
    return this.#port ? { NAVIRA_LINK: `${this.#port}:${this.#token}` } : {}
  }

  #serve(socket: Socket): void {
    let known = false
    let buffer = ''
    const timer = setTimeout(() => socket.destroy(), HELLO_MS)
    socket.unref()
    socket.setEncoding('utf8')
    socket.on('error', () => {})
    socket.on('close', () => clearTimeout(timer))
    socket.on('data', (chunk: string) => {
      buffer += chunk
      if (buffer.length > MAX_LINE) return void socket.destroy()
      const lines = buffer.split('\n')
      buffer = lines.pop()!
      for (const line of lines) {
        let o: { t?: unknown; token?: unknown; mods?: unknown }
        try {
          o = JSON.parse(line) as typeof o
        } catch {
          return void socket.destroy()
        }
        if (!known) {
          if (o?.t !== 'hello' || !this.#valid(o.token)) return void socket.destroy()
          known = true
          clearTimeout(timer)
          socket.write('{"t":"ready"}\n')
          const mods = Object.entries(o.mods ?? {}).filter((e): e is [string, string] => typeof e[1] === 'string')
          this.#events.joined(Object.fromEntries(mods))
        } else if (o?.t === 'changed') this.#events.changed()
      }
    })
  }

  #valid(token: unknown): boolean {
    const given = Buffer.from(String(token))
    const right = Buffer.from(this.#token)
    return given.length === right.length && timingSafeEqual(given, right)
  }
}
