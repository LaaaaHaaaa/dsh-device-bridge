/**
 * The inbound side of a peer link: a tiny HTTP listener that accepts pairing
 * joins and sealed RPC envelopes from another device on the LAN (or through an
 * operator's port-forward). It is intentionally separate from the DSH web
 * server so pairing works even when the GUI is bound to 127.0.0.1 only.
 */

import http from 'node:http'

const MAX_BODY = 12 * 1024 * 1024

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY) {
        reject(new Error('body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8')
        resolve(text === '' ? {} : JSON.parse(text))
      } catch (error) {
        reject(error)
      }
    })
    req.on('error', reject)
  })
}

function json(res, status, body) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
  })
  res.end(payload)
}

export class PeerServer {
  constructor({ bridge, logger = console }) {
    this.bridge = bridge
    this.logger = logger
    this.server = null
    this.port = null
  }

  async start(preferredPort) {
    if (this.server !== null) return this.port
    const failures = []
    for (let offset = 0; offset < 24; offset += 1) {
      const port = preferredPort + offset
      try {
        const actual = await this.#listen(port)
        this.port = actual
        return actual
      } catch (error) {
        // EADDRINUSE is expected when another DSH instance is still alive.
        // EACCES also happens on Windows when Hyper-V/WSL reserves the whole
        // range — keep probing instead of giving up on the first refusal.
        failures.push(error?.code ?? error?.message ?? 'unknown')
      }
    }
    // Preferred window is unusable: let the OS pick any free port. The port is
    // persisted by the caller (bridge.start) and shared during pairing.
    try {
      const actual = await this.#listen(0)
      this.port = actual
      return actual
    } catch (error) {
      failures.push(error?.code ?? error?.message ?? 'unknown')
    }
    throw new Error(`no free peer port near ${preferredPort} (${failures.slice(0, 6).join(', ')})`)
  }

  #listen(port) {
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        this.#handle(req, res).catch((error) => {
          if (!res.headersSent) json(res, 500, { ok: false, error: String(error?.message ?? error) })
          else res.destroy()
        })
      })
      server.once('error', reject)
      server.listen(port, '0.0.0.0', () => {
        server.off('error', reject)
        this.server = server
        const actual = server.address()?.port
        resolve(typeof actual === 'number' ? actual : port)
      })
    })
  }

  async #handle(req, res) {
    const url = new URL(req.url ?? '/', 'http://peer.local')
    if (req.method === 'GET' && url.pathname === '/v1/health') {
      json(res, 200, { ok: true, ...this.bridge.publicIdentity(), port: this.port })
      return
    }
    if (req.method === 'POST' && url.pathname === '/v1/pair/lookup') {
      // Read-only discovery endpoint used over Tailscale/LAN to find which device
      // holds a given pairing code without broadcasting the code itself.
      const body = await readJson(req).catch(() => ({}))
      const result = this.bridge.pairLookup(body)
      json(res, 200, result)
      return
    }
    if (req.method === 'POST' && url.pathname === '/v1/pair/join') {
      const body = await readJson(req)
      const result = await this.bridge.handlePairJoin(body, 'direct')
      json(res, result.ok === true ? 200 : 400, result)
      return
    }
    if (req.method === 'POST' && url.pathname === '/v1/rpc') {
      const raw = await readJson(req)
      // Piggyback mailbox (v1): envelopes arriving in `piggyback` are requests/responses
      // being carried along a working HTTP connection. Any replies to piggybacked
      // REQUESTS are returned in this HTTP response's `piggyback` field alongside any
      // queued outbox items for the caller.
      const isWrapped = raw !== null && typeof raw === 'object' && raw.v === 1 && raw.envelope !== undefined
      this.bridge.noteInbound?.({
        wrapped: isWrapped,
        piggyback: Array.isArray(raw?.piggyback) ? raw.piggyback.length : 0,
        path: 'rpc',
      })
      const envelope = isWrapped ? raw.envelope : raw
      const immediateReplies = []
      const senderId = typeof envelope?.from === 'string' ? envelope.from : (typeof raw?.from === 'string' ? raw.from : '')

      if (isWrapped && Array.isArray(raw.piggyback)) {
        for (const item of raw.piggyback.slice(0, 64)) {
          try {
            const reply = await this.bridge.handleEnvelope(item, { transport: 'mailbox' })
            if (reply !== undefined) immediateReplies.push(reply)
          } catch { /* ignore duplicate or malformed piggyback item */ }
        }
      }

      const response = envelope !== null && envelope !== undefined
        ? await this.bridge.handleEnvelope(envelope, { transport: 'direct' }).catch(() => undefined)
        : undefined

      // CRITICAL backwards-compatibility rule: ONLY return the `{ v: 1, envelope, piggyback }`
      // wrapper when the caller SENT a wrapped `{ v: 1, ... }` request. Legacy clients send
      // bare envelopes and expect a bare envelope back — keep those untouched, and push
      // any queued outbox items into their next turn or pull cycle.
      if (isWrapped) {
        const outbox = senderId !== '' ? this.bridge.drainMailboxOutbox(senderId) : []
        const combined = [...immediateReplies, ...outbox]
        json(res, 200, { v: 1, from: this.bridge.store.device.id, envelope: response ?? { ok: true }, piggyback: combined })
      } else {
        json(res, 200, response ?? { ok: true })
      }
      return
    }
    json(res, 404, { ok: false, error: 'unknown peer route' })
  }

  async stop() {
    const server = this.server
    this.server = null
    if (server === null) return
    await new Promise((resolve) => server.close(resolve))
  }
}
