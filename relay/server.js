#!/usr/bin/env node
/**
 * A zero-dependency relay for dsh-device-bridge.
 *
 * It has one job: move opaque, already-encrypted envelopes between devices that
 * cannot reach each other directly. It never decrypts anything, never stores
 * envelopes on disk, and keeps at most a short in-memory queue per device.
 *
 *   node relay/server.js --port 8787 --token 'a-long-shared-secret'
 *
 * Deploy it on any VPS or NAS reachable by both machines, put it behind TLS
 * (Caddy, Nginx, Cloudflare Tunnel), then paste the HTTPS/WSS origin into the
 * plugin's 设置 → 中转 page on both devices.
 */

import http from 'node:http'
import { randomUUID } from 'node:crypto'

function parseArgs(argv) {
  const out = { port: 8787, token: process.env.DEVICE_BRIDGE_RELAY_TOKEN ?? '', host: '0.0.0.0' }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--port' && argv[index + 1] !== undefined) out.port = Number(argv[++index])
    else if (arg === '--host' && argv[index + 1] !== undefined) out.host = argv[++index]
    else if (arg === '--token' && argv[index + 1] !== undefined) out.token = argv[++index]
  }
  return out
}

const options = parseArgs(process.argv.slice(2))
const MAX_BODY = 16 * 1024 * 1024
const PAIR_TTL_MS = 10 * 60 * 1000
const MAX_QUEUE = 2000

/** deviceId -> envelope[] */
const deviceQueues = new Map()
/** deviceId -> Set<resolve> */
const deviceWaiters = new Map()
/** pairId -> pair record */
const pairs = new Map()

function json(res, status, body) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
  })
  res.end(payload)
}

function readJson(req, limit = MAX_BODY) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        reject(new Error('body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8').trim()
        resolve(text === '' ? {} : JSON.parse(text))
      } catch (error) {
        reject(error)
      }
    })
    req.on('error', reject)
  })
}

function authorized(req) {
  if (options.token === '') return true
  return req.headers['x-relay-token'] === options.token
}

function queueOf(device) {
  let queue = deviceQueues.get(device)
  if (queue === undefined) {
    queue = []
    deviceQueues.set(device, queue)
  }
  return queue
}

function wake(device) {
  const waiters = deviceWaiters.get(device)
  if (waiters === undefined) return
  for (const resolve of [...waiters]) resolve()
}

async function pullDevice(device, waitSeconds) {
  const deadline = Date.now() + Math.max(0, Math.min(waitSeconds, 30)) * 1000
  while (Date.now() <= deadline) {
    const queue = queueOf(device)
    if (queue.length > 0) return queue.splice(0, queue.length)
    const remaining = deadline - Date.now()
    if (remaining <= 0) break
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        const waiters = deviceWaiters.get(device)
        waiters?.delete(settle)
        resolve()
      }, Math.min(remaining, 25000))
      const settle = () => {
        clearTimeout(timer)
        resolve()
      }
      let waiters = deviceWaiters.get(device)
      if (waiters === undefined) {
        waiters = new Set()
        deviceWaiters.set(device, waiters)
      }
      waiters.add(settle)
    })
  }
  return []
}

function prunePairs() {
  const now = Date.now()
  for (const [id, pair] of pairs) {
    if (now - pair.createdAt > PAIR_TTL_MS) pairs.delete(id)
  }
}

async function handle(req, res) {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'relay.local'}`)
  const pathname = url.pathname

  if (req.method === 'GET' && pathname === '/healthz') {
    json(res, 200, { ok: true, service: 'dsh-device-bridge-relay', version: 1, now: Date.now() })
    return
  }

  if (!authorized(req)) {
    json(res, 401, { ok: false, error: 'relay token required' })
    return
  }

  if (req.method === 'POST' && pathname === '/v1/send') {
    const body = await readJson(req)
    const { to, envelope } = body
    if (typeof to !== 'string' || to === '' || envelope === null || typeof envelope !== 'object') {
      json(res, 400, { ok: false, error: 'to and envelope are required' })
      return
    }
    const queue = queueOf(to)
    if (queue.length >= MAX_QUEUE) queue.shift()
    queue.push(envelope)
    wake(to)
    json(res, 200, { ok: true })
    return
  }

  if (req.method === 'GET' && pathname === '/v1/pull') {
    const device = url.searchParams.get('device') ?? ''
    if (device === '') {
      json(res, 400, { ok: false, error: 'device required' })
      return
    }
    const wait = Number(url.searchParams.get('wait') ?? '0')
    const items = await pullDevice(device, Number.isFinite(wait) ? wait : 0)
    json(res, 200, { ok: true, items, now: Date.now() })
    return
  }

  if (req.method === 'POST' && pathname === '/v1/pair/create') {
    const body = await readJson(req)
    const { pairId, codeHash, invite } = body
    if (typeof pairId !== 'string' || typeof codeHash !== 'string' || invite === null || typeof invite !== 'object') {
      json(res, 400, { ok: false, error: 'pairId, codeHash and invite are required' })
      return
    }
    prunePairs()
    pairs.set(pairId, {
      pairId,
      codeHash,
      invite,
      createdAt: Date.now(),
      join: null,
      reply: null,
      joinWaiters: new Set(),
      replyWaiters: new Set(),
    })
    json(res, 200, { ok: true, expiresAt: Date.now() + PAIR_TTL_MS })
    return
  }

  if (req.method === 'POST' && pathname === '/v1/pair/join') {
    const body = await readJson(req)
    const { codeHash, device } = body
    let pair = body.pairId === undefined ? undefined : pairs.get(body.pairId)
    if (pair === undefined && typeof codeHash === 'string') {
      for (const candidate of pairs.values()) {
        if (candidate.codeHash === codeHash && candidate.join === null) {
          pair = candidate
          break
        }
      }
    }
    if (pair === undefined) {
      json(res, 404, { ok: false, error: 'pairing invitation not found or expired' })
      return
    }
    if (pair.codeHash !== codeHash) {
      json(res, 403, { ok: false, error: 'pairing code does not match' })
      return
    }
    if (pair.join !== null) {
      json(res, 409, { ok: false, error: 'another device already claimed this invitation' })
      return
    }
    pair.join = { device, codeHash, proof: body.proof, at: Date.now(), requestId: randomUUID() }
    for (const resolve of [...pair.joinWaiters]) resolve()
    const deadline = Date.now() + 60_000
    while (pair.reply === null && Date.now() < deadline) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, Math.min(25_000, Math.max(1, deadline - Date.now())))
        const settle = () => {
          clearTimeout(timer)
          resolve()
        }
        pair.replyWaiters.add(settle)
      })
    }
    if (pair.reply === null) {
      json(res, 504, { ok: false, error: 'the owner device did not answer; keep both devices online and retry' })
      return
    }
    json(res, 200, { ok: true, reply: pair.reply })
    return
  }

  if (req.method === 'POST' && pathname === '/v1/pair/find') {
    const body = await readJson(req)
    const target = typeof body.codeHash === 'string' ? body.codeHash : ''
    prunePairs()
    for (const pair of pairs.values()) {
      if (pair.codeHash === target && pair.join === null) {
        json(res, 200, { ok: true, invite: pair.invite, expiresAt: pair.createdAt + PAIR_TTL_MS })
        return
      }
    }
    json(res, 404, { ok: false, error: 'pairing invitation not found or expired' })
    return
  }

  if (req.method === 'GET' && pathname === '/v1/pair/pull') {
    const pairId = url.searchParams.get('pairId') ?? ''
    const pair = pairs.get(pairId)
    if (pair === undefined) {
      json(res, 404, { ok: false, error: 'pairing invitation not found or expired' })
      return
    }
    const wait = Math.min(30, Math.max(0, Number(url.searchParams.get('wait') ?? '0') || 0))
    const deadline = Date.now() + wait * 1000
    while (pair.join === null && Date.now() < deadline) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, Math.min(25_000, Math.max(1, deadline - Date.now())))
        const settle = () => {
          clearTimeout(timer)
          resolve()
        }
        pair.joinWaiters.add(settle)
      })
    }
    json(res, 200, { ok: true, join: pair.join, now: Date.now() })
    return
  }

  if (req.method === 'POST' && pathname === '/v1/pair/reply') {
    const body = await readJson(req)
    const pair = pairs.get(body.pairId)
    if (pair === undefined) {
      json(res, 404, { ok: false, error: 'pairing invitation not found or expired' })
      return
    }
    pair.reply = body.reply ?? { ok: false, error: 'empty reply' }
    for (const resolve of [...pair.replyWaiters]) resolve()
    json(res, 200, { ok: true })
    return
  }

  json(res, 404, { ok: false, error: 'unknown relay route' })
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((error) => {
    if (!res.headersSent) json(res, 400, { ok: false, error: String(error?.message ?? error) })
    else res.destroy()
  })
})

server.listen(options.port, options.host, () => {
  const auth = options.token === '' ? 'OPEN (no token set)' : 'token required'
  // eslint-disable-next-line no-console
  console.log(`dsh-device-bridge relay listening on http://${options.host}:${options.port} — ${auth}`)
})
