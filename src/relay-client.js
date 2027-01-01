/**
 * Outbound long-poll client for a relay. Both pairing and normal RPC use the
 * same relay; the relay stores nothing after a frame is delivered.
 */

export class RelayClient {
  constructor({ store, bridge, logger = console }) {
    this.store = store
    this.bridge = bridge
    this.logger = logger
    this.running = false
    this.abort = null
    this.online = false
    this.lastError = ''
    this.lastSeenAt = 0
    this.backoff = 1500
    this.pollPromise = null
  }

  get url() {
    return String(this.store.settings.relayUrl ?? '').replace(/\/+$/, '')
  }

  get token() {
    return String(this.store.settings.relayToken ?? '')
  }

  headers() {
    return this.token === '' ? {} : { 'x-relay-token': this.token }
  }

  start() {
    if (this.running) return
    this.running = true
    this.abort = new AbortController()
    if (this.url !== '') this.#loop()
  }

  stop() {
    this.running = false
    this.abort?.abort()
    this.abort = null
    this.online = false
  }

  restart() {
    this.stop()
    this.start()
  }

  async #loop() {
    while (this.running && this.url !== '') {
      try {
        const url = `${this.url}/v1/pull?device=${encodeURIComponent(this.store.device.id)}&wait=25`
        const response = await fetch(url, {
          headers: this.headers(),
          signal: this.abort?.signal,
        })
        if (!response.ok) throw new Error(`relay HTTP ${response.status}`)
        const data = await response.json()
        this.online = true
        this.lastError = ''
        this.lastSeenAt = Date.now()
        this.backoff = 1500
        for (const envelope of data.items ?? []) {
          try {
            const reply = await this.bridge.handleEnvelope(envelope, { transport: 'relay' })
            if (reply !== undefined) await this.sendEnvelope(reply)
          } catch (error) {
            this.logger.warn?.(`[device-bridge] relay frame failed: ${error?.message ?? error}`)
          }
        }
      } catch (error) {
        if (!this.running) return
        if (error?.name === 'AbortError') return
        this.online = false
        this.lastError = String(error?.message ?? error)
        await new Promise((resolve) => setTimeout(resolve, this.backoff))
        this.backoff = Math.min(this.backoff * 1.8, 30_000)
      }
    }
  }

  async post(path, body, timeoutMs = 15_000) {
    if (this.url === '') throw new Error('relay is not configured')
    const response = await fetch(`${this.url}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...this.headers() },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(data.error ?? `relay HTTP ${response.status}`)
    return data
  }

  async sendEnvelope(envelope) {
    await this.post('/v1/send', { to: envelope.to, envelope })
  }

  async pairCreate(pairId, codeHash, invite) {
    return this.post('/v1/pair/create', { pairId, codeHash, invite })
  }

  async pairJoin(body) {
    return this.post('/v1/pair/join', body, 65_000)
  }

  async pairReply(pairId, reply) {
    return this.post('/v1/pair/reply', { pairId, reply })
  }

  async pairPull(pairId, wait = 25) {
    if (this.url === '') return null
    const response = await fetch(
      `${this.url}/v1/pair/pull?pairId=${encodeURIComponent(pairId)}&wait=${wait}`,
      { headers: this.headers(), signal: AbortSignal.timeout((wait + 10) * 1000) },
    )
    const data = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(data.error ?? `relay HTTP ${response.status}`)
    return data.join ?? null
  }
}
