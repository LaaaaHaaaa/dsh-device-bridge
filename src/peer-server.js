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
    for (let offset = 0; offset < 24; offset += 1) {
      const port = preferredPort + offset
      try {
        await this.#listen(port)
        this.port = port
        return port
      } catch (error) {
        if (error?.code !== 'EADDRINUSE') throw error
      }
    }
    throw new Error(`no free peer port near ${preferredPort}`)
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
        resolve()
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
      const envelope = await readJson(req)
      const response = await this.bridge.handleEnvelope(envelope, { transport: 'direct' })
      if (response === undefined) {
        json(res, 200, { ok: true })
        return
      }
      json(res, 200, response)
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
