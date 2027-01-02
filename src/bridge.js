/**
 * The device bridge runtime.
 *
 * Responsibilities:
 *  - own this device's identity, paired peers, direct listener and relay client;
 *  - expose a small encrypted RPC surface used by another device for workspace,
 *    session, file and memory operations;
 *  - expose the same operations to the browser half through the plugin routes.
 *
 * The browser never talks to a peer directly. All peer calls run inside the
 * Host process, so a browser refresh cannot lose a pairing or a transfer.
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import https from 'node:https'
import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'

import {
  codeHash,
  derivePairKey,
  fingerprintOf,
  pairProof,
  randomPairingCode,
  safeEqual,
  sealEnvelope,
  openEnvelope,
} from './crypto.js'
import { PeerServer } from './peer-server.js'
import { RelayClient } from './relay-client.js'
import { P2PManager } from './p2p.js'
import { ProviderManager } from './providers.js'
import { dshHome } from './store.js'

const INVITE_TTL_MS = 10 * 60 * 1000
const RPC_TIMEOUT_MS = 30_000
const MAX_FILE_CHUNK = 512 * 1024
const MAX_READ_BYTES = 2 * 1024 * 1024

/** Carries the calling Session id from a tool body into the bridge calls it makes. */
const toolSessionStore = new AsyncLocalStorage()

export function runWithToolSession(sessionId, fn) {
  return toolSessionStore.run(sessionId, fn)
}

/**
 * POST JSON and read JSON back, with a separate budget for TCP connect.
 * `fetch` only offers ONE timeout covering connect + response. A firewalled
 * address then holds a 135 s `workspace.query` hostage instead of letting the
 * mailbox race win. Here connecting takes at most `connectTimeoutMs`, while the
 * actual (slow) remote work may still take `timeoutMs`.
 */
function postJsonWithConnectTimeout(url, payload, { connectTimeoutMs = 2500, timeoutMs = 30_000 } = {}) {
  return new Promise((resolve, reject) => {
    let target
    try { target = new URL(url) } catch { reject(new Error('invalid url')); return }
    const transport = target.protocol === 'https:' ? https : http
    const body = Buffer.from(JSON.stringify(payload))
    let connected = false
    let finished = false
    let connectTimer
    const fail = (error) => {
      if (finished) return
      finished = true
      clearTimeout(connectTimer)
      req.destroy()
      reject(error)
    }
    const req = transport.request({
      hostname: target.hostname,
      port: target.port || (target.protocol === 'https:' ? 443 : 80),
      path: `${target.pathname}${target.search}`,
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': body.length, connection: 'close' },
      agent: false,
    }, (res) => {
      const chunks = []
      let size = 0
      res.on('data', (chunk) => {
        size += chunk.length
        if (size > 16 * 1024 * 1024) { fail(new Error('response too large')); return }
        chunks.push(chunk)
      })
      res.on('end', () => {
        if (finished) return
        finished = true
        clearTimeout(connectTimer)
        const status = res.statusCode ?? 0
        if (status < 200 || status >= 300) { reject(new Error(`HTTP ${status}`)); return }
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))) } catch (error) { reject(error) }
      })
      res.on('error', fail)
    })
    connectTimer = setTimeout(() => { if (!connected) fail(new Error('connect timeout')) }, connectTimeoutMs)
    connectTimer.unref?.()
    req.setTimeout(timeoutMs, () => fail(new Error('response timeout')))
    req.on('socket', (socket) => {
      if (socket.connecting === false) { connected = true; clearTimeout(connectTimer); return }
      socket.once('connect', () => { connected = true; clearTimeout(connectTimer) })
    })
    req.on('error', fail)
    req.end(body)
  })
}

function safeName(value) {
  return String(value ?? '')
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80) || 'untitled'
}

function isInside(root, candidate) {
  const rel = path.relative(path.resolve(root), path.resolve(candidate))
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

/**
 * Workspace main directory across DSH 0.3.x and 0.4.x:
 * 0.4.0 (storage domain v3) removed `Workspace.path` and stores folders in the
 * workspace's default environment (`registry.environments.mainDirectory(id)`),
 * whereas 0.3.x exposes `workspace.path` directly.
 */
function workspaceMainDirectory(registry, workspace) {
  if (workspace === undefined || workspace === null) return ''
  if (typeof workspace.path === 'string' && workspace.path !== '') return workspace.path
  const envId = workspace.defaultEnvironmentId
  if (envId !== undefined && envId !== null && typeof registry?.environments?.mainDirectory === 'function') {
    try {
      const dir = registry.environments.mainDirectory(envId)
      if (typeof dir === 'string' && dir !== '') return dir
    } catch { /* ignore */ }
  }
  return ''
}

function stripInjectedContext(raw) {
  let text = String(raw ?? '')
  // Prefer content inside <current_user_request> if the message is wrapped by harness scaffolding.
  const cur = text.match(/<current_user_request>([\s\S]*?)<\/current_user_request>/i)
  if (cur !== null) text = cur[1]
  // Strip system reminders, engram blocks, skill catalogs, context tags.
  text = text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, '')
  text = text.replace(/<engram_[a-z_]*>[\s\S]*?<\/engram_[a-z_]*>/gi, '')
  text = text.replace(/<available_skills>[\s\S]*?<\/available_skills>/gi, '')
  text = text.replace(/<current_user_request>[\s\S]*?<\/current_user_request>/gi, '')
  text = text.replace(/<system>[\s\S]*?<\/system>/gi, '')
  return text.trim()
}

function briefToolLabel(name, argsRaw) {
  let args = {}
  try { args = typeof argsRaw === 'string' ? JSON.parse(argsRaw) : (argsRaw ?? {}) } catch { args = { raw: String(argsRaw ?? '') } }
  const p = (v, n = 56) => {
    const s = String(v ?? '').replace(/\s+/g, ' ').trim()
    return s.length > n ? `${s.slice(0, n)}…` : s
  }
  const labelMap = {
    bash: '运行命令', pwsh: '运行命令', run_code: '运行命令', cua_run_code: '操作电脑', read: '读取文件', write: '写入文件', edit: '编辑文件', apply_patch: '修改补丁',
    glob: '查找文件', grep: '搜索代码', skill: '加载技能', todo_write: '更新任务清单', present: '交付文件', read_image: '读取图片',
    image_search: '搜索图片', generate_image: '生成图片', web_search: '搜索网页', web_fetch: '读取网页', research: '网页调研',
    subagent: '派生子代理', send_message: '发送消息', ask_user_question: '询问用户', cron: '定时任务',
    plugin_manager: '管理插件', list_agents: '查看子智能体', subagent_fork: '派生子代理',
    device_list: '查看设备', device_workspaces: '查看工作区', device_prompt: '给远端会话发消息',
    device_handoff: '跨设备接力', device_memory_sync: '同步记忆', device_pull_workspace: '拉取工作区',
    workspace_query: '查询工作区', workspace_catalog: '查看工作区目录',
    engram_export: '导出记忆', engram_import: '导入记忆', engram_search: '检索记忆', engram_save: '保存记忆',
    terminal_send: '终端输入', terminal_read: '读取终端输出', job_output: '读取任务输出',
  }
  const base = labelMap[name] ?? `工具 ${name}`
  const detail = args.command ?? args.path ?? args.file_path ?? args.pattern ?? args.query ?? args.name ?? args.description ?? args.url ?? args.workspace
  return detail !== undefined ? `${base} · ${p(detail, 68)}` : base
}

function extractRichSessionItems(events, limit = 160) {
  const items = []
  const toolByCall = new Map()
  for (const ev of events ?? []) {
    const t = ev?.type
    const d = ev?.data ?? {}
    if (t === 'user/message') {
      const msg = d.message ?? d
      const role = msg.role ?? d.role
      const srcKind = msg.source?.kind ?? d.source?.kind
      if (role !== 'user') continue
      // Skip harness-only injected context user messages (system reminders etc.) unless source is genuine human user.
      const rawText = Array.isArray(msg.content)
        ? msg.content.filter((c) => c?.type === 'text').map((c) => c.text ?? '').join('\n')
        : String(msg.content ?? '')
      const cleaned = stripInjectedContext(rawText)
      const images = Array.isArray(msg.content) ? msg.content.filter((c) => c?.type === 'image').length : 0
      if (cleaned === '' && images === 0) continue
      // Only genuine human input belongs in the conversation transcript. Harness-injected
      // 'user' events (skill-autoroute notices, engram context, agent instructions, runtime
      // context, job notifications ...) carry a non-'user' source.kind and are skipped.
      if (srcKind !== undefined && srcKind !== 'user') continue
      if (cleaned.startsWith('[skill-autoroute]') || cleaned.startsWith('Local learned pointers')) continue
      items.push({ id: ev.seq, kind: 'user', role: 'user', text: cleaned, images, time: ev.time })
    } else if (t === 'assistant/message') {
      const msg = d.message ?? d
      const content = Array.isArray(msg.content) ? msg.content : []
      const thinking = content.filter((c) => c?.type === 'reasoning' || c?.type === 'thinking').map((c) => c.text ?? '').join('\n').trim()
      const text = content.filter((c) => c?.type === 'text').map((c) => c.text ?? '').join('\n').trim()
      const turn = typeof d.turn === 'number' ? d.turn : undefined
      if (thinking !== '') items.push({ id: `${ev.seq}:think`, kind: 'thinking', text: thinking, time: ev.time, turn })
      if (text !== '') items.push({ id: `${ev.seq}:text`, kind: 'assistant', role: 'assistant', text, time: ev.time, turn })
    } else if (t === 'tool/call') {
      const name = String(d.name ?? 'tool')
      const label = briefToolLabel(name, d.arguments)
      const item = { id: `tool:${ev.seq}`, kind: 'tool', toolName: name, text: label, args: typeof d.arguments === 'string' ? d.arguments : JSON.stringify(d.arguments ?? {}), result: '', time: ev.time, turn: typeof d.turn === 'number' ? d.turn : undefined }
      items.push(item)
      toolByCall.set(String(d.callId ?? ''), item)
    } else if (t === 'tool/result') {
      const callId = String(d.toolCallId ?? d.message?.toolCallId ?? d.message?.source?.callId ?? '')
      const msg = d.message ?? d
      const rawOut = Array.isArray(msg.content) ? msg.content.map((c) => c?.text ?? '').join('\n') : String(msg.content ?? '')
      const item = toolByCall.get(callId)
      if (item !== undefined) item.result = rawOut.slice(0, 2400)
    }
  }
  // Keep the newest items up to the limit. The caller's limit is maxMessages * 3 (min 240),
  // so one long turn (hundreds of tool rows) fills the budget with its own process rows and
  // pushes the earlier conversation out. Those rows are folded anyway — cap the per-turn
  // process rows so more turns survive in the window.
  // A single long turn can emit hundreds of tool/thinking rows; cap each turn's
  // process rows (its assistant answer is always kept) so the trailing window
  // still contains earlier turns of the conversation.
  const cap = Math.max(10, Math.min(400, limit))
  const MAX_PROCESS_PER_TURN = 60
  const byTurn = new Map()
  for (const item of items) {
    if (item.kind === 'assistant' || item.kind === 'user' || typeof item.turn !== 'number') continue
    if (!byTurn.has(item.turn)) byTurn.set(item.turn, [])
    byTurn.get(item.turn).push(item)
  }
  const drop = new Set()
  for (const list of byTurn.values()) {
    if (list.length <= MAX_PROCESS_PER_TURN) continue
    for (const item of list.slice(0, list.length - MAX_PROCESS_PER_TURN)) drop.add(item)
  }
  return items.filter((item) => !drop.has(item)).slice(-cap)
}

/** Turn spans (start/end timestamps + reason) used by the remote view to fold process rows like the native chat. */
function extractTurnSpans(events, limit = 120) {
  const spans = new Map()
  for (const ev of events ?? []) {
    const d = ev?.data ?? {}
    if (ev?.type === 'turn/start' && typeof d.turn === 'number') {
      spans.set(d.turn, { turn: d.turn, startedAt: ev.time, endedAt: null, reason: '' })
    } else if (ev?.type === 'turn/end' && typeof d.turn === 'number') {
      const span = spans.get(d.turn) ?? { turn: d.turn, startedAt: null, endedAt: null, reason: '' }
      span.endedAt = ev.time
      span.reason = String(d.reason?.kind ?? '')
      spans.set(d.turn, span)
    }
  }
  return [...spans.values()].slice(-Math.max(10, limit))
}

/** The model name of the latest assistant message — shown in the composer like the native model picker. */
function extractLastModel(events) {
  let model = ''
  for (const ev of events ?? []) {
    if (ev?.type !== 'assistant/message') continue
    const src = ev?.data?.message?.source
    if (typeof src?.model === 'string' && src.model !== '') model = src.model
  }
  return model
}

function textOfMessage(message) {
  const content = message?.content ?? message?.message?.content ?? []
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((part) => {
      if (typeof part === 'string') return part
      if (part?.type === 'text') return part.text ?? ''
      if (part?.type === 'image') return '[图片]'
      return ''
    })
    .filter((text) => text !== '')
    .join('\n')
}

function textFromRecordEntry(entry) {
  if (!entry || typeof entry !== 'object') return ''
  const ev = entry.event ?? entry
  const type = String(ev?.type ?? entry?.type ?? '')
  const data = ev?.data ?? ev
  const text = textOfMessage(data).trim()
  if (text !== '' && (type === 'assistant/message' || type.includes('assistant'))) return text
  // Some projections return plain message objects
  if (entry?.role === 'assistant') return textOfMessage(entry)
  return ''
}

function collectNetworkAddresses(port) {
  const out = []
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === 'IPv4' && entry.internal === false) out.push(`http://${entry.address}:${port}`)
    }
  }
  return out
}

export class DeviceBridge {
  constructor(ctx, store, logger = console) {
    this.ctx = ctx
    this.store = store
    this.logger = logger
    this.pendingInvites = new Map()
    this.pendingCalls = new Map()
    this.mailboxOutbox = new Map() // targetPeerId -> envelope[] (requests waiting to be pulled)
    this.replyCache = new Map() // envelope.id -> { reply, at } — idempotent re-delivery
    this.inflightReplies = new Map() // envelope.id -> Promise<reply|undefined> (concurrent duplicates)
    this.listenerRetryTimer = null
    this.callLog = [] // recent remote calls made on behalf of a Session (newest first)
    this.callSeq = 0
    // Lightweight transport diagnostics surfaced in `status()` (no secrets) so a
    // stuck peer link can be told apart from a peer that simply never polls.
    this.diag = {
      wrapped: 0,
      bare: 0,
      piggybackItems: 0,
      outboxDrained: 0,
      mailboxServed: 0,
      mailboxResolved: 0,
      mailboxTimeouts: 0,
      lastInboundAt: 0,
      lastInboundMethod: '',
      lastInboundPath: '',
      methods: {},
    }
    this.lastOutboxPush = new Map() // targetPeerId -> last direct attempt timestamp
    this.peerActiveTransport = new Map() // peerId -> last badge transport (for change log)
    this.transportLog = []
    this.seenEnvelopes = new Map()
    this.pendingPairPolls = new Map()
    /** peerId -> Map<envelope id, receivedAt> for replay rejection. */
    this.seenEnvelopes = new Map()
    this.peerServer = new PeerServer({ bridge: this, logger })
    this.relay = new RelayClient({ store, bridge: this, logger })
    this.p2p = new P2PManager({ bridge: this, store, logger })
    this.providerUrls = []
    this.addrHealth = new Map() // address -> { okAt, failAt, avgMs }
    this.provider = new ProviderManager({ ctx, bridge: this, store, logger })
    this.startedAt = Date.now()
    this.lastHeartbeat = 0
    this.heartbeatTimer = null
    this.fuseTimer = null
    this.fusing = false
    this.engramCache = { at: 0, available: false }
  }

  async start() {
    const listening = await this.#listenPeerServer()
    if (!listening) {
      // The inbound listener is only ONE of several transports. On Windows a
      // Hyper-V/WSL reserved port range can make every bind fail with EACCES;
      // never let that abort the mailbox poller, P2P, relay or heartbeat.
      this.listenerRetryTimer = setInterval(() => void this.#listenPeerServer(), 30_000)
      this.listenerRetryTimer.unref?.()
    }
    this.relay.start()
    this.p2p.start()
    this.#startHeartbeat()
    this.#startMailboxPoller()
    void this.provider.refresh(true).catch(() => {})
    this.providerTimer = setInterval(() => void this.provider.refresh().catch(() => {}), 600_000)
    this.providerTimer.unref?.()
  }

  /** Bind the inbound peer listener; resolves false instead of throwing so other transports still start. */
  async #listenPeerServer() {
    if (this.peerServer.server !== null) return true
    try {
      const port = await this.peerServer.start(Number(this.store.settings.listenPort) || 51888)
      this.port = port
      this.store.updateSettings({ listenPort: port })
      if (this.listenerRetryTimer != null) {
        clearInterval(this.listenerRetryTimer)
        this.listenerRetryTimer = null
      }
      return true
    } catch (error) {
      this.logger.warn?.(`[device-bridge] peer listener unavailable (will retry): ${error?.message ?? error}`)
      return false
    }
  }

  async dispose() {
    if (this.heartbeatTimer !== null) clearInterval(this.heartbeatTimer)
    this.heartbeatTimer = null
    if (this.fuseTimer !== null) clearInterval(this.fuseTimer)
    this.fuseTimer = null
    if (this.listenerRetryTimer != null) clearInterval(this.listenerRetryTimer)
    this.listenerRetryTimer = null
    if (this.providerTimer) clearInterval(this.providerTimer)
    this.providerTimer = null
    if (this.mailboxTimer !== null) { clearInterval(this.mailboxTimer); this.mailboxTimer = null }
    this.relay.stop()
    this.p2p.stop()
    await this.peerServer.stop()
  }

  #startHeartbeat() {
    const seconds = Math.max(10, Number(this.store.settings.heartbeatSeconds) || 25)
    const tick = async () => {
      if (Date.now() - this.lastHeartbeat < seconds * 1000) return
      this.lastHeartbeat = Date.now()
      for (const peer of this.store.peers) {
        try {
          const started = Date.now()
          // Longer than the old 4s: on a one-way link the ping is answered through the
          // mailbox, which only the peer's next poll picks up.
          const result = await this.call(peer.id, 'ping', {}, 12_000)
          this.store.touchPeer(peer.id, { latencyMs: Date.now() - started })
          if (Array.isArray(result?.addresses) && result.addresses.length > 0) {
            this.#learnPeerAddresses(peer.id, result.addresses)
          }
        } catch {
          /* offline peers are expected; status shows the last seen time */
        }
      }
    }
    this.heartbeatTimer = setInterval(() => void tick(), 5000)
    void tick()
  }

  /** Adopt the addresses a peer reports about itself (its listener may have moved ports). */
  #learnPeerAddresses(peerId, addresses) {
    const peer = this.store.peer(peerId)
    if (peer === undefined) return false
    const clean = [...new Set((addresses ?? [])
      .filter((a) => typeof a === 'string' && /^https?:\/\//.test(a))
      .map((a) => a.replace(/\/+$/, '')))]
    if (clean.length === 0) return false
    const current = (peer.addresses ?? []).map((a) => String(a).replace(/\/+$/, ''))
    if (clean.length === current.length && clean.every((a, i) => a === current[i])) return false
    this.store.touchPeer(peerId, { addresses: clean })
    this.logger.warn?.(`[device-bridge] peer ${peer.name} addresses updated: ${clean.join(', ')}`)
    return true
  }

  #startAutoFuse() {
    const tick = () => {
      if (this.fusing) return
      this.fusing = true
      void this.autoFuse().finally(() => {
        this.fusing = false
      })
    }
    const timer = setTimeout(tick, 6000)
    timer.unref?.()
    this.fuseTimer = setInterval(tick, 5 * 60 * 1000)
    this.fuseTimer.unref?.()
  }

  publicIdentity() {
    const device = this.store.device
    return {
      id: device.id,
      name: device.name,
      platform: device.platform,
      publicKey: device.publicKey,
      fingerprint: fingerprintOf(device.publicKey),
      version: 1,
    }
  }

  addresses() {
    return collectNetworkAddresses(this.port ?? this.store.settings.listenPort)
  }

  /** This host's own loopback DSH Web target — the ONLY destination a P2P tunnel may reach. */
  webTarget() {
    const server = this.ctx.get?.('webServer') ?? this.webServer
    const port = server?.port
    if (typeof port !== 'number' || port <= 0) return null
    return { host: '127.0.0.1', port }
  }

  /**
   * Describe this host's DSH Web UI for a paired peer: its local origin and a
   * login URL carrying the process launch token (minted by the ordinary
   * host-authentication-token entry-url contribution — the same one the
   * startup banner prints). Returned over the encrypted peer channel only;
   * never store or log the token.
   */
  webNative() {
    const server = this.ctx.get?.('webServer') ?? this.webServer
    const port = server?.port
    if (typeof port !== 'number' || port <= 0) {
      return { ok: false, error: '本机没有运行中的 DSH Web 服务' }
    }
    let origin = ''
    try { origin = server.getOrigin() } catch { origin = `http://127.0.0.1:${port}` }
    let token = ''
    try {
      const base = this.ctx.get?.('webApp')?.getAdvertisedUrl?.() ?? `${origin}/`
      const entries = []
      // Re-ask the installed auth plugin(s) for their entry URL: the same
      // webserver/entry-url event dsh-web-app fires at startup.
      this.ctx.emit(server, 'webserver/entry-url', base, entries)
      for (const entry of entries) {
        try {
          const url = new URL(entry.url)
          const candidate = url.searchParams.get('token')
          if (typeof candidate === 'string' && candidate !== '') { token = candidate; break }
        } catch { /* not a URL */ }
      }
    } catch (error) {
      this.logger?.warn?.(`[device-bridge] webNative entry-url: ${error?.message ?? error}`)
    }
    return {
      ok: true,
      origin,
      port,
      protocol: server.protocol ?? 'http:',
      token,
      tokenAvailable: token !== '',
    }
  }

  /** Public provider URLs the host currently accepts for this bridge's peer API. */
  setProviderUrls(urls) {
    this.providerUrls = Array.isArray(urls) ? urls.filter((url) => typeof url === 'string' && /^https?:\/\//.test(url)) : []
  }

  /** All addresses another device may try for this bridge: LAN first, then provider tunnels. */
  allAddresses() {
    const providerAddrs = this.providerShareableAddresses ?? []
    return [...new Set([
      ...this.addresses(),
      ...this.providerUrls,
      ...providerAddrs,
      ...(this.store.settings.providerUrl ? [this.store.settings.providerUrl] : []),
    ])]
  }

  /** Remember the transport the badge shows, and log every change (diagnostics). */
  #noteTransport(peerId, transport) {
    const prev = this.peerActiveTransport.get(peerId)
    if (prev === transport) return
    this.peerActiveTransport.set(peerId, transport)
    if (this.transportLog === undefined) this.transportLog = []
    this.transportLog.unshift({ at: Date.now(), peerId, from: prev ?? null, to: transport })
    if (this.transportLog.length > 80) this.transportLog.length = 80
  }

  status() {
    const now = Date.now()
    return {
      device: {
        ...this.publicIdentity(),
        addresses: this.allAddresses(),
        port: this.port ?? this.store.settings.listenPort,
        startedAt: this.startedAt,
      },
      peers: this.store.peers.map((peer) => {
        const online = now - (peer.lastSeenAt ?? 0) < Math.max(90_000, (Number(this.store.settings.heartbeatSeconds) || 25) * 4_000)
        const p2pOpen = this.p2p.isOpen(peer.id)
        // Determine the ACTUAL transport in use for outgoing calls (never report p2p unless the channel is open):
        let activeTransport = 'unknown'
        if (p2pOpen) activeTransport = 'p2p'
        else if (peer.transport === 'provider') activeTransport = 'tunnel'
        else if (peer.transport === 'relay') activeTransport = 'relay'
        else if (peer.transport === 'direct') {
          // Direct HTTP is in use — distinguish Tailscale mesh vs local LAN.
          activeTransport = (peer.addresses ?? []).some((a) => /^https?:\/\/100\./.test(String(a))) ? 'tailscale' : 'direct'
        } else if (online) {
          if ((peer.addresses ?? []).some((a) => /^https?:\/\/100\./.test(String(a)))) activeTransport = 'tailscale'
          else activeTransport = 'direct'
        }
        this.#noteTransport(peer.id, online ? activeTransport : 'offline')
        return {
          id: peer.id,
          name: peer.name,
          platform: peer.platform ?? '',
          fingerprint: peer.fingerprint,
          addresses: peer.addresses ?? [],
          relayUrl: peer.relayUrl ?? '',
          pairedAt: peer.pairedAt,
          lastSeenAt: peer.lastSeenAt ?? 0,
          online,
          transport: p2pOpen ? 'p2p' : (peer.transport ?? 'unknown'),
          activeTransport: online ? activeTransport : 'offline',
          latencyMs: peer.latencyMs ?? null,
          p2p: this.p2p.state(peer.id),
          // Why is the transport what it is? (connectionState + last transition + drop count)
          p2pDetail: typeof this.p2p.detail === 'function' ? this.p2p.detail(peer.id) : null,
        }
      }),
      settings: {
        relayUrl: this.store.settings.relayUrl,
        relayTokenSet: this.store.settings.relayToken !== '',
        relayMode: this.store.settings.relayMode,
        listenPort: this.port ?? this.store.settings.listenPort,
        memoryScopes: this.store.settings.memoryScopes,
        autoSyncMemory: this.store.settings.autoSyncMemory,
      },
      relay: {
        configured: this.relay.url !== '',
        online: this.relay.online,
        lastError: this.relay.lastError,
      },
      memory: {
        available: this.engramCache.available,
      },
      mirrors: this.store.mirrors.length,
      tools: ['device_list', 'device_workspaces', 'device_prompt', 'device_handoff', 'device_memory_sync', 'device_pull_workspace']
        .filter((name) => this.ctx.tools?.get?.(name) !== undefined),
      p2p: {
        available: this.p2p.available !== false,
        active: this.store.peers.filter((peer) => this.p2p.state(peer.id) === 'p2p').length,
        drops: this.p2p.drops ?? {},
      },
      mailbox: {
        ...this.diag,
        outbox: Object.fromEntries([...this.mailboxOutbox].map(([peerId, queue]) => [peerId, Array.isArray(queue) ? queue.length : 0])),
        pendingCalls: this.pendingCalls.size,
        sealedAt: this.pendingCalls.size > 0 ? [...this.pendingCalls.keys()].slice(0, 3) : [],
      },
      provider: this.provider.snapshot(),
      sessionTiming: this.lastSessionTiming ?? null,
      // Recent activeTransport changes, newest first — proves (or disproves)
      // the P2P↔fallback flip after the fix.
      transportLog: (this.transportLog ?? []).slice(0, 30),
    }
  }

  createInvite() {
    this.#pruneInvites()
    const pairId = randomUUID()
    const code = randomPairingCode()
    const invite = {
      v: 1,
      pairId,
      device: { ...this.publicIdentity(), addresses: this.allAddresses(), port: this.port },
      relayUrl: this.relay.url,
      providerUrl: this.providerUrls[0] ?? this.store.settings.providerUrl ?? '',
      expiresAt: Date.now() + INVITE_TTL_MS,
    }
    const pending = {
      pairId,
      code,
      codeHash: codeHash(code),
      invite,
      createdAt: Date.now(),
      expiresAt: invite.expiresAt,
      owner: this.store.device.id,
      state: 'waiting',
    }
    this.pendingInvites.set(pairId, pending)
    if (this.relay.url !== '') {
      this.relay
        .pairCreate(pairId, pending.codeHash, invite)
        .then(() => this.#startPairPoll(pending))
        .catch((error) => {
          this.logger.warn?.(`[device-bridge] pair create on relay failed: ${error?.message ?? error}`)
        })
    }
    return {
      pairId,
      code,
      relayUrl: this.relay.url,
      addresses: this.allAddresses(),
      expiresAt: invite.expiresAt,
      invite,
      inviteText: JSON.stringify(invite),
    }
  }

  cancelInvite(pairId) {
    if (pairId === undefined) {
      this.pendingInvites.clear()
      return true
    }
    return this.pendingInvites.delete(pairId)
  }

  /** Public, read-only pairing lookup: only reveals active (unexpired) invite info. */
  pairLookup(body = {}) {
    this.#pruneInvites()
    const pending = [...this.pendingInvites.values()][0] ?? null
    const codeHashes = Array.isArray(body.codeHashes) ? body.codeHashes.slice(0, 32).filter((x) => typeof x === 'string') : []
    let match = null
    if (pending !== null && Date.now() <= pending.expiresAt) {
      if (codeHashes.includes(pending.codeHash)) match = 'hash-matched'
      return {
        ok: true,
        device: { id: this.store.device.id, name: this.store.device.name, publicKey: this.store.device.publicKey, fingerprint: fingerprintOf(this.store.device.publicKey) },
        port: this.port ?? this.store.settings.listenPort,
        hasActiveInvite: true,
        invite: match !== null || codeHashes.length === 0 ? pending.invite : null,
        expiresAt: pending.expiresAt,
      }
    }
    return {
      ok: true,
      device: { id: this.store.device.id, name: this.store.device.name, publicKey: this.store.device.publicKey, fingerprint: fingerprintOf(this.store.device.publicKey) },
      port: this.port ?? this.store.settings.listenPort,
      hasActiveInvite: false,
      expiresAt: null,
    }
  }

  /** List online Tailscale peer IPv4 addresses via the tailscale CLI (fast, read-only). */
  async tailscalePeerAddresses() {
    const { findTailscaleBinary } = await import('./tailscale.js')
    const { execFile } = await import('node:child_process')
    const bin = findTailscaleBinary()
    if (!bin) return []
    return new Promise((resolve) => {
      execFile(bin, ['status', '--json'], { timeout: 6000 }, (err, stdout) => {
        if (err) return resolve([])
        try {
          const st = JSON.parse(String(stdout))
          const out = []
          for (const peer of Object.values(st.Peer ?? {})) {
            if (peer.Online !== true) continue
            const ip = (peer.TailscaleIPs ?? []).find((x) => typeof x === 'string' && x.includes('.'))
            if (ip) out.push({ ip, hostname: peer.HostName ?? ip, dnsName: peer.DNSName ?? '' })
          }
          resolve(out)
        } catch { resolve([]) }
      })
    })
  }

  /**
   * Scan online Tailscale nodes for device-bridge peer servers and active invites.
   * Safe & fast: 2.5s timeout per probe, runs concurrently.
   */
  async discoverTailscalePeers(code = '', extraAddresses = []) {
    let nodes = await this.tailscalePeerAddresses()
    // Allow explicit extra hosts (e.g. manual Tailscale IP entry) to join the scan list.
    for (const raw of Array.isArray(extraAddresses) ? extraAddresses : []) {
      const clean = String(raw ?? '').replace(/^https?:\/\//, '').replace(/\/.*$/, '').split(':')[0].trim()
      if (clean !== '' && !nodes.some((n) => n.ip === clean)) nodes.push({ ip: clean, hostname: clean, dnsName: '', manual: true })
    }
    const targetHash = String(code ?? '').trim() === '' ? null : codeHash(String(code).replace(/[^A-Za-z0-9]/g, '').toUpperCase())
    // PeerServer tries preferredPort..preferredPort+23 when a port is occupied.
    const candidatePorts = Array.from({ length: 24 }, (_, i) => 51888 + i)
    const probes = []
    for (const node of nodes) {
      for (const port of candidatePorts) {
        probes.push((async () => {
          try {
            const response = await fetch(`http://${node.ip}:${port}/v1/pair/lookup`, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ codeHashes: targetHash ? [targetHash] : [] }),
              signal: AbortSignal.timeout(2500),
            })
            if (!response.ok) return null
            const data = await response.json()
            if (data?.device?.id === this.store.device.id) return null // ignore self
            const matchedInvite = targetHash !== null && data.hasActiveInvite && data.invite !== null
            return {
              ip: node.ip,
              hostname: node.hostname,
              address: `http://${node.ip}:${port}`,
              deviceId: data.device?.id ?? '',
              deviceName: data.device?.name ?? node.hostname,
              fingerprint: data.device?.fingerprint ?? '',
              hasActiveInvite: data.hasActiveInvite === true,
              codeMatched: matchedInvite,
              expiresAt: data.expiresAt ?? null,
            }
          } catch { return null }
        })())
      }
    }
    const results = await Promise.all(probes)
    const found = []
    const seen = new Set()
    for (const item of results) {
      if (!item || seen.has(item.deviceId)) continue
      seen.add(item.deviceId)
      found.push(item)
    }
    // Nodes visible on Tailscale (and online) where we did NOT find an open bridge port
    const unresponsiveNodes = nodes
      .filter((n) => !found.some((f) => f.ip === n.ip))
      .map((n) => ({ ip: n.ip, hostname: n.hostname, manual: n.manual === true }))
    return {
      tailscaleAvailable: nodes.length > 0,
      localTailscaleIps: Object.values(os.networkInterfaces()).flat().filter((n) => n && n.family === 'IPv4' && String(n.address).startsWith('100.')).map((n) => n.address),
      nodesScanned: nodes,
      unresponsiveNodes,
      devices: found,
    }
  }

  activeInvite() {
    this.#pruneInvites()
    const pending = [...this.pendingInvites.values()][0]
    if (pending === undefined) return null
    return {
      pairId: pending.pairId,
      code: pending.code,
      relayUrl: this.relay.url,
      addresses: this.allAddresses(),
      expiresAt: pending.expiresAt,
      invite: pending.invite,
      inviteText: JSON.stringify(pending.invite),
      state: pending.state,
    }
  }

  #pruneInvites() {
    const now = Date.now()
    for (const [id, pending] of this.pendingInvites) {
      if (now > pending.expiresAt) this.pendingInvites.delete(id)
    }
  }

  async #startPairPoll(pending) {
    if (this.pendingPairPolls.has(pending.pairId)) return
    const controller = new AbortController()
    this.pendingPairPolls.set(pending.pairId, controller)
    while (!controller.signal.aborted && this.pendingInvites.has(pending.pairId)) {
      try {
        const join = await this.relay.pairPull(pending.pairId, 25)
        if (join === null) continue
        const reply = await this.handlePairJoin(
          { pairId: pending.pairId, codeHash: join.codeHash, device: join.device, proof: join.proof },
          'relay',
        )
        await this.relay.pairReply(pending.pairId, reply)
      } catch (error) {
        if (controller.signal.aborted) return
        await new Promise((resolve) => setTimeout(resolve, 2000))
      }
    }
    this.pendingPairPolls.delete(pending.pairId)
  }

  /** Owner side of a pairing join; direct and relay both land here. */
  async handlePairJoin(body, transport = 'direct') {
    const pairId = String(body?.pairId ?? '')
    const pending = this.pendingInvites.get(pairId)
    if (pending === undefined) return { ok: false, error: '配对邀请不存在或已过期' }
    if (Date.now() > pending.expiresAt) {
      this.pendingInvites.delete(pairId)
      return { ok: false, error: '配对邀请已过期，请在原设备重新生成' }
    }
    if (!safeEqual(body?.codeHash ?? '', pending.codeHash)) {
      return { ok: false, error: '配对码不正确' }
    }
    const device = body?.device
    if (device === null || typeof device !== 'object' || typeof device.publicKey !== 'string') {
      return { ok: false, error: '对方设备信息不完整' }
    }
    const key = derivePairKey({
      pairId,
      code: pending.code,
      privateKey: this.store.device.privateKey,
      publicKey: this.store.device.publicKey,
      peerPublicKey: device.publicKey,
    })
    const expected = pairProof(key, 'joiner', pairId, device.id, this.store.device.id)
    if (!safeEqual(body?.proof ?? '', expected)) {
      return { ok: false, error: '设备密钥校验失败，请重新配对' }
    }
    const ownerProof = pairProof(key, 'owner', pairId, this.store.device.id, device.id)
    const peer = {
      id: device.id,
      name: String(device.name ?? '未命名设备').slice(0, 60),
      platform: String(device.platform ?? ''),
      publicKey: device.publicKey,
      fingerprint: fingerprintOf(device.publicKey),
      key: key.toString('base64'),
      addresses: Array.isArray(device.addresses) ? device.addresses.filter((a) => typeof a === 'string') : [],
      relayUrl: this.relay.url,
      pairedAt: Date.now(),
      lastSeenAt: Date.now(),
      transport,
    }
    this.store.addPeer(peer)
    this.pendingInvites.delete(pairId)
    pending.state = 'paired'
    return {
      ok: true,
      owner: { ...this.publicIdentity(), addresses: this.allAddresses(), port: this.port },
      relayUrl: this.relay.url,
      proof: ownerProof,
    }
  }

  /**
   * Joiner side. Accepts a scanned invite JSON or `{ code, relayUrl }`, finds
   * the invitation on the relay when needed, derives the same key, and stores
   * the owner as a peer after verifying its proof.
   */
  async joinInvite({ code, relayUrl, invite } = {}) {
    const pairingCode = String(code ?? '').replace(/[^A-Za-z0-9]/g, '').toUpperCase()
    if (!/^[A-Z0-9]{8,20}$/.test(pairingCode)) throw new Error('配对码格式不正确，请从另一台电脑复制完整配对码')
    let descriptor = invite
    if (descriptor !== null && typeof descriptor === 'object' &&
        descriptor.device === undefined && descriptor.invite !== null &&
        typeof descriptor.invite === 'object') {
      descriptor = descriptor.invite
    }
    if (descriptor === null || typeof descriptor !== 'object') {
      const relay = this.relay
      const oldUrl = this.store.settings.relayUrl
      if (typeof relayUrl === 'string' && relayUrl.trim() !== '' && relayUrl.trim() !== oldUrl) {
        this.store.updateSettings({ relayUrl: relayUrl.trim() })
        relay.restart()
      }
      // 1) Auto-discover via Tailscale (no relay needed!)
      const tsDiscovery = await this.discoverTailscalePeers(pairingCode).catch(() => ({ devices: [] }))
      const matched = (tsDiscovery.devices ?? []).find((d) => d.codeMatched && d.hasActiveInvite)
      if (matched !== undefined) {
        // Build a descriptor from the peer's active invite so we don't need the user to paste JSON.
        try {
          const resp = await fetch(`${matched.address}/v1/pair/lookup`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ codeHashes: [codeHash(pairingCode)] }),
            signal: AbortSignal.timeout(4000),
          })
          const data = await resp.json()
          if (data?.invite) descriptor = { ...data.invite, device: { ...data.invite.device, addresses: [...(data.invite.device?.addresses ?? []), matched.address] } }
        } catch { /* fall through */ }
      }
      // 2) Direct LAN scan by codeHash (local /24 subnet hint from our own interfaces) as a bonus if still null
      if (descriptor === null && relay.url !== '') {
        descriptor = await this.#findInviteOnRelay(pairingCode)
      }
      if (descriptor === null) {
        if (tsDiscovery.devices && tsDiscovery.devices.length > 0) {
          const other = tsDiscovery.devices[0]
          throw new Error(`已在 Tailscale 上找到「${other.deviceName}」，但它当前没有等待配对的有效邀请。请先在对方电脑打开「配对设备 → 在本机显示配对码」点击生成。`)
        }
        throw new Error('在 Tailscale 在线设备上未找到正在等待配对的电脑。请确认：1) 两台电脑都登录了同一个 Tailscale 且已连接；2) 两台电脑都已安装并启用本插件；3) 对方电脑已打开配对弹窗生成配对码。')
      }
    }
    if (descriptor === null || typeof descriptor !== 'object' || typeof descriptor.pairId !== 'string') {
      throw new Error('邀请内容无效')
    }
    const owner = descriptor.device
    if (owner === null || typeof owner !== 'object' || typeof owner.publicKey !== 'string') {
      throw new Error('邀请中缺少对方设备公钥')
    }
    if (descriptor.expiresAt !== undefined && Date.now() > descriptor.expiresAt) {
      throw new Error('邀请已过期，请在原设备重新生成')
    }
    const key = derivePairKey({
      pairId: descriptor.pairId,
      code: pairingCode,
      privateKey: this.store.device.privateKey,
      publicKey: this.store.device.publicKey,
      peerPublicKey: owner.publicKey,
    })
    const device = { ...this.publicIdentity(), addresses: this.allAddresses(), port: this.port }
    const proof = pairProof(key, 'joiner', descriptor.pairId, device.id, owner.id)
    const request = {
      pairId: descriptor.pairId,
      codeHash: codeHash(pairingCode),
      device,
      proof,
    }
    let reply = null
    const rawDirect = Array.isArray(owner.addresses) ? owner.addresses : []
    const directAddresses = [...rawDirect].sort((a, b) => (/^http:\/\/100\./.test(b) ? 1 : 0) - (/^http:\/\/100\./.test(a) ? 1 : 0))
    for (const address of directAddresses) {
      try {
        const response = await fetch(`${String(address).replace(/\/+$/, '')}/v1/pair/join`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(request),
          signal: AbortSignal.timeout(6000),
        })
        const data = await response.json()
        if (data.ok === true) {
          reply = data
          break
        }
      } catch {
        /* try the next address, then relay */
      }
    }
    if (reply === null) {
      if (this.relay.url === '') throw new Error('无法直连对方，且未配置中转')
      const relayed = await this.relay.pairJoin({ ...request, pairId: descriptor.pairId })
      reply = relayed?.reply ?? relayed
    }
    if (reply?.ok !== true) throw new Error(reply?.error ?? '对方拒绝了配对')
    const expected = pairProof(key, 'owner', descriptor.pairId, owner.id, device.id)
    if (!safeEqual(reply.proof ?? '', expected)) throw new Error('对方设备身份校验失败')
    const peer = {
      id: owner.id,
      name: String(owner.name ?? '未命名设备').slice(0, 60),
      platform: String(owner.platform ?? ''),
      publicKey: owner.publicKey,
      fingerprint: fingerprintOf(owner.publicKey),
      key: key.toString('base64'),
      addresses: Array.isArray(reply.owner?.addresses) ? reply.owner.addresses : directAddresses,
      relayUrl: this.relay.url,
      pairedAt: Date.now(),
      lastSeenAt: Date.now(),
      transport: 'direct',
    }
    this.store.addPeer(peer)
    return { peer: { id: peer.id, name: peer.name, fingerprint: peer.fingerprint }, relayUrl: this.relay.url }
  }

  async #findInviteOnRelay(code) {
    const response = await fetch(`${this.relay.url}/v1/pair/find`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(this.relay.token === '' ? {} : { 'x-relay-token': this.relay.token }) },
      body: JSON.stringify({ codeHash: codeHash(code) }),
      signal: AbortSignal.timeout(15_000),
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(data.error ?? `中转查询失败：HTTP ${response.status}`)
    if (data.invite === undefined || data.invite === null) throw new Error('中转上没有找到这个配对码，请确认两台设备配置了同一个中转')
    return data.invite
  }

  /** Resolve a peer key buffer. */
  #keyOf(peer) {
    const key = Buffer.from(peer.key ?? '', 'base64')
    if (key.length !== 32) throw new Error('peer key is missing; pair again')
    return key
  }

  /**
   * Carry P2P signaling ONLY over non-P2P HTTP paths (provider tunnel, LAN
   * direct, self-hosted relay) so `p2p.offer` never recurses back into the P2P
   * data channel it is trying to establish.
   */
  async sendSignal(peerId, method, params = {}, timeoutMs = 15_000) {
    const peer = this.store.peer(peerId)
    if (peer === undefined) throw new Error('设备未配对')
    const key = this.#keyOf(peer)
    const rpcId = randomUUID()
    const request = sealEnvelope({
      from: this.store.device.id,
      to: peer.id,
      key,
      body: { kind: 'request', rpcId, method, params },
    })
    const candidates = []
    for (const address of [...this.providerUrls, this.store.settings.providerUrl, ...(peer.addresses ?? [])]) {
      const clean = String(address ?? '').replace(/\/+$/, '')
      if (clean !== '' && !candidates.includes(clean)) candidates.push(clean)
    }
    // Deliver signaling via BOTH direct HTTP race AND reverse mailbox queue at the same
    // time (whichever reaches the peer first delivers the SDP; duplicate offers are ignored
    // by `p2p.handleOffer` when a channel for the same offer arrives). Avoid duplicate offers
    // by tagging the mailbox item as the same envelope — `handleEnvelope` dedupes by envelope.id.
    const mailboxPromise = this.deliverViaMailbox(peer, key, rpcId, request, timeoutMs).catch(() => undefined)
    const attempts = candidates.map(async (address) => {
      const response = await fetch(`${address}/v1/rpc`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(request),
        signal: AbortSignal.timeout(Math.min(timeoutMs, 2500)),
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const envelope = await response.json()
      const rbody = openEnvelope(envelope, key)
      if (rbody.kind !== 'response' || rbody.rpcId !== rpcId) throw new Error('mismatch')
      if (rbody.ok !== true) {
        const err = new Error(rbody.error ?? 'remote call failed')
        if (rbody.code) err.code = rbody.code
        throw err
      }
      return rbody.result
    })
    try {
      return await Promise.any([...attempts, this.getMailboxResult(peer, rpcId, mailboxPromise)])
    } catch {
      if (this.relay.url !== '') return this.callViaRelay(peer, key, rpcId, request, timeoutMs)
      throw new Error('P2P 信令正在通过反向通道重试中，请稍候')
    }
  }

  async getMailboxResult(_peer, _rpcId, promise) {
    const val = await promise
    if (val === undefined || val === null) throw new Error('mailbox-empty')
    return val
  }

  #addressScore(address) {
    const h = this.addrHealth.get(address)
    if (h === undefined) return 500 // untested: mid priority
    if (h.failAt && Date.now() - h.failAt < 45_000 && (!h.okAt || h.failAt > h.okAt)) return -1 // temporarily blacklisted (still tried only as background last resort)
    if (h.okAt && h.avgMs !== undefined) return h.avgMs
    return 1000
  }

  #rankAddresses(addresses) {
    const unique = [...new Set((addresses ?? []).map((a) => String(a).replace(/\/+$/, '')).filter(Boolean))]
    unique.sort((a, b) => this.#addressScore(b) - this.#addressScore(a))
    const good = unique.filter((u) => this.#addressScore(u) >= 0)
    return good.length > 0 ? good : unique
  }

  #recordAddressResult(address, ok, ms) {
    if (typeof address !== 'string' || address === '') return
    const h = this.addrHealth.get(address) ?? { okAt: 0, failAt: 0, avgMs: undefined }
    if (ok) {
      h.okAt = Date.now()
      h.avgMs = h.avgMs === undefined ? ms : Math.round(h.avgMs * 0.6 + ms * 0.4)
    } else {
      h.failAt = Date.now()
    }
    this.addrHealth.set(address, h)
  }

  /** Drain up to 32 queued envelopes waiting for targetPeerId to pull via mailbox. */
  drainMailboxOutbox(peerId) {
    const queue = this.mailboxOutbox.get(peerId)
    if (!Array.isArray(queue) || queue.length === 0) return []
    const drained = queue.splice(0, 32)
    this.diag.outboxDrained += drained.length
    return drained
  }

  #dropFromOutbox(peerId, envelopeId) {
    const queue = this.mailboxOutbox.get(peerId)
    if (!Array.isArray(queue)) return
    const idx = queue.findIndex((item) => item.id === envelopeId)
    if (idx >= 0) queue.splice(idx, 1)
  }

  /** Called by PeerServer for every /v1/rpc request (used for transport diagnostics). */
  noteInbound({ wrapped = false, piggyback = 0, path = '' } = {}) {
    this.diag.lastInboundAt = Date.now()
    this.diag.lastInboundPath = path
    if (wrapped) this.diag.wrapped += 1
    else this.diag.bare += 1
    this.diag.piggybackItems += Math.max(0, Number(piggyback) || 0)
  }

  /**
   * Mailbox poller — solves ONE-WAY HTTP reachability:
   * When PC-A cannot open a TCP connection to PC-B (e.g. Windows firewall blocks
   * inbound 51888), PC-B CAN still connect to PC-A. Every 1.5s, this machine asks
   * reachable peers "do you have mail for me?" over outbound HTTP POSTs; the peer
   * answers in the HTTP response body with envelopes addressed to us (`to === us`).
   * We execute them locally and POST any resulting response envelopes straight
   * back to the address that worked.
   */
  #startMailboxPoller() {
    if (this.mailboxTimer != null) return
    this.mailboxTimer = setInterval(() => void this.#pollMailboxes(), 1500)
    this.mailboxTimer.unref?.()
    void this.#pollMailboxes()
  }

  #sealPingEnvelope(peer) {
    try {
      const key = this.#keyOf(peer)
      return sealEnvelope({
        from: this.store.device.id,
        to: peer.id,
        key,
        body: { kind: 'request', rpcId: randomUUID(), method: 'ping', params: {} },
      })
    } catch { return null }
  }

  async #mailboxFetch(baseAddress, envelope, piggyback = [], timeoutMs = 2500) {
    const response = await fetch(`${baseAddress}/v1/rpc`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ v: 1, from: this.store.device.id, envelope, piggyback }),
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const raw = await response.json()
    const list = []
    if (raw !== null && typeof raw === 'object' && raw.v === 1) {
      if (raw.envelope && typeof raw.envelope.id === 'string') list.push(raw.envelope)
      if (Array.isArray(raw.piggyback)) list.push(...raw.piggyback.slice(0, 64))
    } else if (raw && typeof raw.id === 'string') {
      list.push(raw)
    }
    return list
  }

  async #handleInboundEnvelope(env, transport = 'mailbox') {
    try {
      const reply = await this.handleEnvelope(env, { transport })
      return reply ?? null
    } catch {
      return null
    }
  }

  /** One mailbox round-trip raced over every known address — never wait on a dead LAN IP first. */
  async #mailboxFetchAny(peer, envelope, piggyback = []) {
    const addresses = (peer.addresses ?? []).map((a) => String(a).replace(/\/+$/, '')).filter(Boolean)
    if (addresses.length === 0) throw new Error('no address')
    const attempts = this.#rankAddresses(addresses).map(async (address) => {
      const t0 = Date.now()
      try {
        const list = await this.#mailboxFetch(address, envelope, piggyback, 2500)
        this.#recordAddressResult(address, true, Date.now() - t0)
        return { address, list }
      } catch (error) {
        this.#recordAddressResult(address, false, Date.now() - t0)
        throw error
      }
    })
    return Promise.any(attempts)
  }

  async #pollMailboxes() {
    if (this.mailboxPolling) return
    this.mailboxPolling = true
    try {
      for (const peer of this.store.peers) {
        const p2pOpen = this.p2p.isOpen(peer.id)
        const myQueueForPeer = this.mailboxOutbox.get(peer.id)?.length ?? 0
        // When P2P is open and nothing is queued, skip the mailbox trip.
        if (p2pOpen && myQueueForPeer === 0) continue
        let envelope = this.#sealPingEnvelope(peer)
        if (envelope === null) continue
        let piggyback = []
        let reachable = false
        // Up to 3 rounds: each reply can carry further piggybacked requests from the peer.
        for (let round = 0; round < 3; round += 1) {
          let result
          try {
            result = await this.#mailboxFetchAny(peer, envelope, piggyback)
          } catch { break }
          reachable = true
          const replies = []
          for (const item of result.list) {
            const reply = await this.#handleInboundEnvelope(item, 'mailbox')
            if (reply !== null) replies.push(reply)
          }
          if (replies.length === 0) break
          piggyback = replies.slice(0, 64)
          envelope = this.#sealPingEnvelope(peer)
          if (envelope === null) break
        }
        if (reachable && !this.p2p.isOpen(peer.id) && this.p2p.state(peer.id) !== 'connecting') this.p2p.maybeInitiate(peer.id)
      }
    } finally {
      this.mailboxPolling = false
    }
  }

  deliverViaMailbox(peer, key, rpcId, envelope, timeoutMs) {
    const pid = peer.id
    if (!this.mailboxOutbox.has(pid)) this.mailboxOutbox.set(pid, [])
    const queue = this.mailboxOutbox.get(pid)
    // Avoid queueing the exact same envelope object twice
    if (!queue.some((e) => e.id === envelope.id)) {
      if (queue.length > 80) queue.shift()
      queue.push(envelope)
    }

    const promise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pendingCalls.has(rpcId)) {
          this.pendingCalls.delete(rpcId)
          this.diag.mailboxTimeouts += 1
          reject(new Error(`「${peer.name}」暂未回应（正在通过反向信箱投递）`))
        }
      }, timeoutMs)
      timer.unref?.()
      if (!this.pendingCalls.has(rpcId)) {
        this.pendingCalls.set(rpcId, {
          resolve: (value) => {
            clearTimeout(timer)
            this.pendingCalls.delete(rpcId)
            this.diag.mailboxResolved += 1
            resolve(value)
          },
          reject: (error) => { clearTimeout(timer); this.pendingCalls.delete(rpcId); reject(error) },
        })
      }
    })

    void this.#kickImmediatePush(peer, envelope)
    return promise
  }

  async #kickImmediatePush(peer, envelope) {
    const addresses = (peer.addresses ?? []).map((a) => String(a).replace(/\/+$/, '')).filter(Boolean)
    await Promise.allSettled(addresses.map(async (address) => {
      try {
        const items = await this.#mailboxFetch(address, envelope, [], 2000)
        const queue = this.mailboxOutbox.get(peer.id)
        if (queue) {
          const idx = queue.findIndex((e) => e.id === envelope.id)
          if (idx >= 0) queue.splice(idx, 1)
        }
        const replies = []
        for (const item of items) {
          const r = await this.#handleInboundEnvelope(item, 'direct')
          if (r !== null) replies.push(r)
        }
        if (replies.length > 0) {
          await this.#mailboxFetch(address, this.#sealPingEnvelope(peer), replies, 2500).catch(() => {})
        }
      } catch { /* peer TCP unreachable from here */ }
    }))
  }

  async callViaRelay(peer, key, rpcId, request, timeoutMs) {
    const result = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingCalls.delete(rpcId)
        reject(new Error(`「${peer.name}」在 ${Math.round(timeoutMs / 1000)} 秒内没有回应`))
      }, timeoutMs)
      this.pendingCalls.set(rpcId, {
        resolve: (value) => { clearTimeout(timer); this.pendingCalls.delete(rpcId); resolve(value) },
        reject: (error) => { clearTimeout(timer); this.pendingCalls.delete(rpcId); reject(error) },
      })
      this.relay.sendEnvelope(request).catch((error) => {
        this.pendingCalls.get(rpcId)?.reject(error)
      })
    })
    // Only report the fallback transport when there is no healthy P2P channel:
    // an individual request may have timed out past P2P (long RPC → 10s cap)
    // while the channel is still open — flipping `transport` here made the
    // badge hop between P2P and relay whenever one slow call finished.
    if (!this.p2p.isOpen(peer.id)) this.store.touchPeer(peer.id, { transport: 'relay' })
    return result
  }

  /**
   * One sealed request. Transport policy, in strict priority order:
   *   1. WebRTC P2P data channel  — fastest; once open it carries zero provider traffic.
   *   2. Provider / tunnel URLs (Tailscale Funnel, manual tunnel) — encrypted HTTP via the
   *      HTTPS endpoint, tried before any LAN hop that is not directly reachable.
   *   3. Pairing-time direct addresses / LAN HTTP.
   *   4. Self-hosted / operator relay long-poll — final fallback only.
   * When a provider tunnel is configured and reachable, P2P is (re)established in
   * the background so normal traffic leaves the provider's metered quota as soon
   * as possible; the provider path then only carries signaling.
   */
  async call(peerId, method, params = {}, timeoutMs = RPC_TIMEOUT_MS) {
    const peer = this.store.peer(peerId)
    const record = peer === undefined ? null : this.#beginCallRecord(peer, method)
    if (record === null) return this.#callInner(peerId, method, params, timeoutMs)
    try {
      const result = await this.#callInner(peerId, method, params, timeoutMs)
      this.#endCallRecord(record, 'done')
      return result
    } catch (error) {
      this.#endCallRecord(record, 'failed', error)
      throw error
    }
  }

  /** Start tracking a remote call for the Session panel's 「调用对方」 activity (tool-initiated only). */
  #beginCallRecord(peer, method) {
    const sessionId = toolSessionStore.getStore()
    if (typeof sessionId !== 'string' || sessionId === '') return null
    const record = {
      id: `call-${Date.now().toString(36)}-${(this.callSeq += 1).toString(36)}`,
      sessionId,
      peerId: peer.id,
      peerName: peer.name,
      platform: peer.platform ?? '',
      method,
      startedAt: Date.now(),
      endedAt: null,
      status: 'running',
      transport: '',
      error: '',
    }
    this.callLog.unshift(record)
    if (this.callLog.length > 80) this.callLog.length = 80
    return record
  }

  #endCallRecord(record, status, error) {
    record.status = status
    record.endedAt = Date.now()
    if (error !== undefined) record.error = String(error?.message ?? error).slice(0, 300)
    record.transport = this.store.peer(record.peerId)?.transport ?? ''
  }

  /** Recent cross-device calls made by a Session's agent, newest first. */
  recentCallActivity() {
    const cutoff = Date.now() - 10 * 60_000
    this.callLog = this.callLog.filter((item) => item.status === 'running' || (item.endedAt ?? item.startedAt) >= cutoff)
    return this.callLog
  }

  async #callInner(peerId, method, params = {}, timeoutMs = RPC_TIMEOUT_MS) {
    const peer = this.store.peer(peerId)
    if (peer === undefined) throw new Error('设备未配对')
    const key = this.#keyOf(peer)
    const rpcId = randomUUID()
    const request = sealEnvelope({
      from: this.store.device.id,
      to: peer.id,
      key,
      body: { kind: 'request', rpcId, method, params },
    })

    // 1. WebRTC P2P data channel — zero provider quota, lowest latency (sub-10ms on Tailscale/LAN).
    if (this.p2p.isOpen(peer.id)) {
      try {
        const reply = await this.p2p.request(peer.id, request, Math.min(timeoutMs, 10_000))
        if (reply !== undefined) {
          const body = openEnvelope(reply, key)
          if (body.kind === 'response' && body.rpcId === rpcId) {
            this.store.touchPeer(peer.id, { transport: 'p2p' })
            if (body.ok !== true) {
              const err = new Error(body.error ?? 'remote call failed')
              if (body.code) err.code = body.code
              if (Array.isArray(body.activity)) err.activity = body.activity
              throw err
            }
            return body.result
          }
        }
      } catch (e) {
        if (e?.message && !/timeout|closed|timed out|timed out/i.test(e.message) && !/timed out/.test(e.message)) {
          // Propagate real remote business errors only if response arrived (handled above); otherwise fall through.
        }
      }
    }
    this.p2p.maybeInitiate(peer.id)

    // 2. HTTP direct + reverse mailbox raced from t=0 (never block on dead firewall IPs!).
    const isProvider = (address) => address === this.store.settings.providerUrl || this.providerUrls.includes(address)
    const candidateAddresses = [
      ...this.providerUrls,
      ...(this.store.settings.providerUrl ? [this.store.settings.providerUrl] : []),
      ...this.#rankAddresses(peer.addresses ?? []),
    ]
    const nonIdempotent = method === 'workspace.query' || method === 'sessions.prompt' || method === 'sessions.create'
    const httpBudget = nonIdempotent ? Math.max(timeoutMs, 25_000) : Math.min(timeoutMs, 2500)

    const runHttp = async (address) => {
      const t0 = Date.now()
      try {
        const response = await fetch(`${address}/v1/rpc`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(request),
          signal: AbortSignal.timeout(httpBudget),
        })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const envelope = await response.json()
        const rbody = openEnvelope(envelope, key)
        if (rbody.kind !== 'response' || rbody.rpcId !== rpcId) throw new Error('mismatch')
        this.#recordAddressResult(address, true, Date.now() - t0)
        return { address, rbody }
      } catch (error) {
        if (!nonIdempotent || error?.name !== 'AbortError') this.#recordAddressResult(address, false, Date.now() - t0)
        throw error
      }
    }

    // Mailbox deliver registers pendingCalls[rpcId] — run it for both paths so handleEnvelope resolves it.
    const mailboxPromise = this.deliverViaMailbox(peer, key, rpcId, request, timeoutMs)
    // Filter undefined resolutions from internal timeout/cancel in mailbox so Promise.any only accepts real values.
    const cleanMailbox = mailboxPromise.then((v) => (v === undefined ? Promise.reject(new Error('empty')) : v))

    try {
      if (nonIdempotent) {
        // Only send to ONE target (no multi-machine execution). Fast connect-or-give-up:
        // a firewalled address must not hold the call for its whole (long) budget — the
        // mailbox, which the peer pulls, is raced against it from t=0.
        if (candidateAddresses.length === 0) return await cleanMailbox
        const address = candidateAddresses[0]
        const httpAttempt = (async () => {
          const t0 = Date.now()
          try {
            const envelope = await postJsonWithConnectTimeout(`${address}/v1/rpc`, request, {
              connectTimeoutMs: 2500,
              timeoutMs: httpBudget,
            })
            const rbody = openEnvelope(envelope, key)
            if (rbody.kind !== 'response' || rbody.rpcId !== rpcId) throw new Error('mismatch')
            this.#recordAddressResult(address, true, Date.now() - t0)
            if (rbody.ok !== true) return { remoteError: rbody }
            return { address, result: rbody.result }
          } catch (error) {
            this.#recordAddressResult(address, false, Date.now() - t0)
            throw error
          }
        })()
        const mailboxAttempt = cleanMailbox.then((result) => ({ result, mailbox: true }))
        const winner = await Promise.any([httpAttempt, mailboxAttempt])
        if (winner.remoteError !== undefined) {
          throw Object.assign(new Error(winner.remoteError.error ?? 'remote call failed'), {
            code: winner.remoteError.code,
            nonRetryable: true,
          })
        }
        if (winner.address !== undefined && !this.p2p.isOpen(peer.id)) {
          this.store.touchPeer(peer.id, { transport: isProvider(winner.address) ? 'provider' : 'direct' })
        }
        this.#dropFromOutbox(peer.id, request.id)
        return winner.result
      }
      const httpPromises = candidateAddresses.map(runHttp).map((p) => p.then((r) => {
        if (r.rbody.ok !== true) throw new Error(r.rbody.error ?? 'remote error')
        return { address: r.address, result: r.rbody.result }
      }))
      // Use race-to-first-SUCCESS (Promise.any), combining HTTP direct & mailbox.
      const winner = await Promise.any([...httpPromises, cleanMailbox])
      this.#dropFromOutbox(peer.id, request.id)
      if (winner && typeof winner === 'object' && 'result' in winner && 'address' in winner) {
        if (!this.p2p.isOpen(peer.id)) this.store.touchPeer(peer.id, { transport: isProvider(winner.address) ? 'provider' : 'direct' })
        return winner.result
      }
      return winner
    } catch (error) {
      if (error?.nonRetryable === true) throw error
      if (this.relay.url !== '') return this.callViaRelay(peer, key, rpcId, request, timeoutMs)
      throw new Error(`暂时连不上「${peer.name}」（正在后台建立直连通道，请稍后再试）`)
    }
  }

  /** Handle one inbound envelope; returns an envelope to send back when needed. */
  async handleEnvelope(envelope, opts = {}) {
    if (envelope === null || typeof envelope !== 'object' || envelope.to !== this.store.device.id) {
      throw new Error('envelope is not addressed to this device')
    }
    const id = typeof envelope.id === 'string' ? envelope.id : ''
    if (id !== '') {
      // The same sealed request can arrive twice (HTTP race + mailbox kick, or
      // several mailbox addresses at once). Reply with the ORIGINAL response
      // instead of failing the second delivery with 'duplicate envelope'.
      const cached = this.replyCache.get(id)
      if (cached !== undefined) {
        if (Date.now() - cached.at < 10 * 60_000) return cached.reply
        this.replyCache.delete(id)
      }
      const inflight = this.inflightReplies.get(id)
      if (inflight !== undefined) return inflight
    }
    const work = this.#handleEnvelopeOnce(envelope, opts).then((reply) => {
      if (id !== '' && reply !== undefined) {
        this.replyCache.set(id, { reply, at: Date.now() })
        if (this.replyCache.size > 1024) {
          const cutoff = Date.now() - 10 * 60_000
          for (const [key, entry] of this.replyCache) {
            if (entry.at < cutoff) this.replyCache.delete(key)
          }
        }
      }
      return reply
    })
    if (id !== '') {
      this.inflightReplies.set(id, work)
      work.then(() => { this.inflightReplies.delete(id) }, () => { this.inflightReplies.delete(id) })
    }
    return work
  }

  async #handleEnvelopeOnce(envelope, { transport = 'relay' } = {}) {
    if (envelope === null || typeof envelope !== 'object' || envelope.to !== this.store.device.id) {
      throw new Error('envelope is not addressed to this device')
    }
    const now = Date.now()
    if (typeof envelope.ts !== 'number' || Math.abs(now - envelope.ts) > 5 * 60_000) {
      throw new Error('envelope expired')
    }
    if (this.seenEnvelopes.has(envelope.id)) throw new Error('duplicate envelope')
    this.seenEnvelopes.set(envelope.id, now)
    if (this.seenEnvelopes.size > 4096) {
      for (const [id, at] of this.seenEnvelopes) {
        if (now - at > 10 * 60_000) this.seenEnvelopes.delete(id)
      }
    }
    const peer = this.store.peer(envelope.from)
    if (peer === undefined) throw new Error(`unknown peer ${String(envelope.from).slice(0, 40)}`)
    if (!Number.isFinite(envelope.ts) || Math.abs(Date.now() - envelope.ts) > 5 * 60_000) {
      throw new Error('envelope timestamp is outside the accepted window')
    }
    let seen = this.seenEnvelopes.get(peer.id)
    if (seen === undefined) {
      seen = new Map()
      this.seenEnvelopes.set(peer.id, seen)
    }
    if (seen.has(envelope.id)) throw new Error('replayed envelope')
    seen.set(envelope.id, Date.now())
    if (seen.size > 2000) {
      const cutoff = Date.now() - 10 * 60_000
      for (const [id, at] of seen) {
        if (at < cutoff) seen.delete(id)
      }
    }
    const key = this.#keyOf(peer)
    const body = openEnvelope(envelope, key)
    if (body.kind === 'request') {
      const m = String(body.method ?? '')
      this.diag.methods[m] = (this.diag.methods[m] ?? 0) + 1
      this.diag.lastInboundMethod = m
    }
    // Inbound envelopes can arrive over several paths (direct HTTP, reverse
    // mailbox, P2P). Never let a request that happened to take a fallback path
    // overwrite the transport of a healthy, open P2P channel — that was the
    // other half of the P2P↔fallback badge flicker.
    this.store.touchPeer(peer.id, this.p2p.isOpen(peer.id) ? {} : { transport })

    if (body.kind === 'response') {
      const pending = this.pendingCalls.get(body.rpcId)
      if (pending === undefined) return undefined
      if (body.ok === true) pending.resolve(body.result)
      else {
        const err = new Error(body.error ?? 'remote call failed')
        err.code = body.code
        err.activity = Array.isArray(body.activity) ? body.activity : undefined
        pending.reject(err)
      }
      return undefined
    }

    if (body.kind !== 'request') throw new Error('unknown envelope body')
    let result
    try {
      result = await this.dispatchRpc(body.method, body.params ?? {}, peer)
      return sealEnvelope({
        from: this.store.device.id,
        to: peer.id,
        key,
        body: { kind: 'response', rpcId: body.rpcId, ok: true, result },
      })
    } catch (error) {
      return sealEnvelope({
        from: this.store.device.id,
        to: peer.id,
        key,
        body: {
          kind: 'response',
          rpcId: body.rpcId,
          ok: false,
          error: String(error?.message ?? error),
          ...(typeof error?.code === 'string' ? { code: error.code } : {}),
          ...(Array.isArray(error?.activity) ? { activity: error.activity } : {}),
        },
      })
    }
  }

  /** The encrypted peer API. Every method is also reachable from the UI. */
  async dispatchRpc(method, params, peer) {
    switch (method) {
      case 'ping':
        return {
          pong: true,
          device: this.publicIdentity(),
          time: Date.now(),
          // The listener can move to the next free port (EADDRINUSE) or to an
          // OS-assigned port when the whole range is reserved by Windows; let
          // the calling peer refresh its stored addresses from this reply.
          addresses: this.allAddresses(),
          port: this.port ?? this.store.settings.listenPort,
        }
      case 'device.info':
        return { device: { ...this.publicIdentity(), addresses: this.allAddresses(), port: this.port } }
      case 'p2p.offer':
        return this.p2p.handleOffer(peer.id, params)
      case 'p2p.state':
        return { state: this.p2p.state(peer.id), available: this.p2p.available !== false }
      case 'web.native':
        // The peer's own DSH Web UI: origin + a browser login URL/token so the
        // local native-page proxy can serve that real web app in an iframe.
        return this.webNative()
      case 'workspaces.list':
        return this.localWorkspaces()
      case 'workspace.query':
        return this.collectWorkspaceQuery(params ?? {}, { remotePeerId: peer?.id })
      case 'sessions.events':
        return this.sessionEvents(params.sessionId, params.maxMessages)
      case 'sessions.prompt':
        return this.sessionPrompt(params.sessionId, params.text, params.mode, params.modelSelection)
      case 'sessions.model':
        return this.sessionModels(params.sessionId, params.provider, params.model, params.reasoningEffort)
      case 'sessions.permission':
        return this.sessionPermission(params.sessionId, params.preset)
      case 'sessions.stop':
        return this.sessionStop(params.sessionId)
      case 'sessions.create':
        return this.sessionCreate(params)
      case 'sessions.rename':
        return this.sessionRename(String(params.sessionId ?? ''), String(params.title ?? ''))
      case 'sessions.fork':
        return this.sessionFork(String(params.sessionId ?? ''))
      case 'sessions.archive':
        return this.sessionArchive(String(params.sessionId ?? ''), params.stopActivity === true)
      case 'sessions.unarchive':
        return this.sessionUnarchive(String(params.sessionId ?? ''))
      case 'sessions.pin':
        return this.sessionPin(String(params.sessionId ?? ''), params.pinned === true)
      case 'sessions.read':
        return this.sessionMarkRead(String(params.sessionId ?? ''), params.unread === true)
      case 'workspaces.rename':
        return this.workspaceRename(String(params.workspaceId ?? ''), String(params.title ?? ''))
      case 'workspaces.delete':
        return this.workspaceDelete(String(params.workspaceId ?? ''))
      case 'workspaces.archiveAll':
        return this.workspaceArchiveAll(String(params.workspaceId ?? ''))
      case 'sessions.state':
        return this.ctx.sessionController.state({ sessionId: params.sessionId }, AbortSignal.timeout(10_000))
      case 'files.list':
        return this.filesList(params.root, params.path)
      case 'files.read':
        return this.filesRead(params.root, params.path, params.maxBytes)
      case 'files.chunk':
        return this.filesChunk(params.root, params.path, params.offset, params.length)
      case 'files.manifest':
        return this.filesManifest(params.root)
      case 'memory.export':
        return this.memoryExport(params.scopes)
      case 'memory.import':
        return this.memoryImport(params.scope, params.data)
      case 'memory.status':
        return { available: await this.engramAvailable(true), scopes: this.store.settings.memoryScopes }
      default:
        throw new Error(`unknown peer method: ${method}`)
    }
  }

  async localWorkspaces() {
    const records = await this.ctx.sessionQuery.listSessions(AbortSignal.timeout(12_000))
    const recordMap = new Map(records.map((record) => [record.header.id, record]))
    const headerOrigin = new Map(records.map((record) => [record.header.id, record.header.origin]))

    // Read the session list through the same cached summary projections the
    // native sidebar uses. `readTitleSnapshots()` folds titles from full
    // session logs; on a profile with hundreds of sessions that meant reading
    // all of them before the workspace list could render (and, with the 10s
    // poll below, overlapping scans kept the Host busy indefinitely).
    // Titles come from `projections.values.title`; a cold cache miss just
    // yields the fallback title rather than delaying the whole list.
    const summaries = new Map()
    const metaById = new Map()
    try {
      const listed = await this.ctx.sessionController.list({}, AbortSignal.timeout(12_000))
      for (const item of listed?.items ?? []) {
        summaries.set(item.sessionId, item)
        metaById.set(item.sessionId, item)
      }
    } catch (error) {
      this.logger.warn?.(`[device-bridge] session summaries unavailable; serving untitled rows: ${error?.message ?? error}`)
    }
    const presentationOf = (id, createdAt) => {
      // resolved after logMtimes is initialized below
      return sessionPresentation(id, createdAt)
    }

    // `summary.updatedAt` comes from the projection cache's `lastPromptAt`
    // and falls back to `createdAt` when a cache row has not been refreshed
    // for the current format version (common on 0.2.x-era logs). Reading the
    // session log directory's mtime is metadata-only (one stat per session,
    // no decompression) and gives true "last active" ordering without reading
    // any conversation content. Cache for 30s to keep the 10s poll cheap.
    let logMtimes = new Map()
    if (Date.now() - (this.logMtimeCache?.at ?? 0) > 30_000) {
      const map = new Map()
      try {
        const root = path.join(dshHome(), 'sessions')
        const projectDirs = await fs.promises.readdir(root, { withFileTypes: true })
        const queue = []
        for (const pd of projectDirs) {
          if (!pd.isDirectory()) continue
          queue.push(path.join(root, pd.name))
        }
        while (queue.length > 0) {
          const dir = queue.shift()
          let entries = []
          try { entries = await fs.promises.readdir(dir, { withFileTypes: true }) } catch { continue }
          for (const entry of entries) {
            if (!entry.isDirectory()) continue
            const sub = path.join(dir, entry.name)
            try {
              const st = await fs.promises.stat(sub)
              if (st.mtimeMs > 0) map.set(entry.name, st.mtimeMs)
            } catch { /* session dir vanished */ }
          }
        }
      } catch {
        /* custom session root — leave map empty */
      }
      this.logMtimeCache = { at: Date.now(), map }
      logMtimes = map
    } else {
      logMtimes = this.logMtimeCache.map
    }
    const sessionPresentation = (id, createdAt) => {
      const summary = summaries.get(id)
      const projections = summary?.projections?.values ?? {}
      const title = projections.title
      const mtime = logMtimes.get(id)
      const hasPrompt = summary?.projections?.values?.sessionListMetadata?.lastPromptAt != null
        || (typeof title === 'string' && title !== '')
        || (mtime !== undefined && mtime - createdAt > 2000)
      return {
        title: typeof title === 'string' && title !== '' ? title : '',
        updatedAt: Math.max(summary?.updatedAt ?? 0, mtime ?? 0, createdAt),
        running: summary?.running === true,
        blank: summary?.blank === true && !hasPrompt,
        origin: summary?.origin ?? headerOrigin.get(id),
      }
    }

    const registry = this.ctx.workspaceRegistry
    const archivedIds = [...(registry?.archivedSessionIds ?? [])]
    const pinnedIds = [...(registry?.pinnedSessionIds ?? [])]
    const pinnedSet = new Set(pinnedIds)
    const archivedSet = new Set(archivedIds)
    const pinRank = new Map(pinnedIds.map((id, index) => [id, index]))

    const toSessionRow = (header, fallbackLive) => {
      const presentation = presentationOf(header.id, header.createdAt)
      return {
        id: header.id,
        title: presentation.title || (presentation.blank ? '' : '未命名会话'),
        createdAt: header.createdAt,
        updatedAt: presentation.updatedAt,
        live: fallbackLive === true,
        running: presentation.running,
        blank: presentation.blank,
        origin: presentation.origin,
        pinned: !archivedSet.has(header.id) && pinnedSet.has(header.id),
        archived: archivedSet.has(header.id),
      }
    }
    // Keep pinned rows at the top of each group just like the native sidebar.
    const sortSessions = (left, right) => {
      if (left.pinned !== right.pinned) return left.pinned ? -1 : 1
      if (left.pinned && right.pinned) return (pinRank.get(left.id) ?? 0) - (pinRank.get(right.id) ?? 0)
      return right.updatedAt - left.updatedAt
    }

    const cwdBySession = new Map()
    for (const item of summaries.values()) {
      if (typeof item.cwd === 'string' && item.cwd !== '') cwdBySession.set(item.sessionId, item.cwd)
    }
    const workspaces = this.ctx.workspaceRegistry.list()
      .map((workspace) => {
      const rawHeaders = typeof workspace.sessionIds !== 'undefined'
        ? workspace.sessionIds.map((id) => recordMap.get(id)?.header).filter((header) => header !== undefined)
        : (typeof workspace.getSessionHeaders === 'function' ? workspace.getSessionHeaders() : [])
      const mainPath = workspaceMainDirectory(registry, workspace)
        || (rawHeaders.length > 0 ? (recordMap.get(rawHeaders[0].id)?.header?.cwd ?? '') : '')
        || (rawHeaders.length > 0 ? (cwdBySession.get(rawHeaders[0].id) ?? '') : '')
      if (mainPath !== '' && isInside(this.store.mirrorRoot, mainPath)) return null
      const sessions = rawHeaders.map((header) => {
        const record = recordMap.get(header.id)
        return toSessionRow(header, record?.live)
      })
      return {
        id: workspace.id,
        title: workspace.title,
        path: mainPath,
        sessions: sessions.sort(sortSessions),
      }
      })
      .filter((workspace) => workspace !== null)
    const grouped = new Set(workspaces.flatMap((workspace) => workspace.sessions.map((session) => session.id)))
    const loose = records
      .filter((record) => !grouped.has(record.header.id))
      .map((record) => toSessionRow(record.header, record.live))
      .sort(sortSessions)
      .slice(0, 80)
    return { workspaces, loose, archivedSessionIds: archivedIds, pinnedSessionIds: pinnedIds }
  }

  async sessionRename(sessionId, title) {
    if (sessionId === '' || title.trim() === '') throw new Error('会话标题不能为空')
    const result = await this.ctx.sessionController.rename(
      { sessionId, title: title.trim() },
      AbortSignal.timeout(30_000),
    )
    return result
  }

  async sessionFork(sessionId) {
    if (sessionId === '') throw new Error('缺少会话 id')
    return this.ctx.sessionController.fork({ sessionId }, AbortSignal.timeout(60_000))
  }

  async sessionArchive(sessionId, stopActivity = false) {
    const registry = this.ctx.workspaceRegistry
    try {
      await registry.archiveSession(sessionId, stopActivity ? { stopActivity: true } : {})
    } catch (error) {
      const rpcCode = error?.rpcError?.code ?? error?.code
      const activeCode = error?.name === 'WorkspaceActiveSessionError' || error?.name === 'WorkspaceArchiveError' && rpcCode === 'workspace/session-active' || rpcCode === 'workspace/session-active'
      const wrapped = new Error(error?.rpcError?.message ?? error?.message ?? String(error))
      wrapped.code = activeCode ? 'workspace/session-active' : (rpcCode ?? 'archive/failed')
      const activity = error?.activity ?? error?.details?.activity ?? error?.rpcError?.details?.activity
      wrapped.activity = Array.isArray(activity) ? activity : []
      throw wrapped
    }
    return { archivedSessionIds: [...(registry.archivedSessionIds ?? [])] }
  }

  async sessionUnarchive(sessionId) {
    const registry = this.ctx.workspaceRegistry
    await registry.unarchiveSession(sessionId)
    return { archivedSessionIds: [...(registry.archivedSessionIds ?? [])] }
  }

  async sessionPin(sessionId, pinned = true) {
    const registry = this.ctx.workspaceRegistry
    if (pinned) await registry.pinSession(sessionId)
    else await registry.unpinSession(sessionId)
    return { pinnedSessionIds: [...(registry.pinnedSessionIds ?? [])] }
  }

  async sessionMarkRead(sessionId, unread = false) {
    const service = this.ctx.get?.('sessionStatus')
    if (service === undefined) throw new Error('当前版本不支持会话未读标记')
    let throughTurn = 0
    try {
      const snapshot = await this.ctx.sessionQuery.readSession(sessionId)
      for (const event of snapshot.events ?? []) {
        if (event.type === 'turn/end' && typeof event.data?.turn === 'number') throughTurn = Math.max(throughTurn, event.data.turn)
      }
    } catch {
      /* mark without a known turn still records manualUnread */
    }
    await service.mark(sessionId, unread ? { type: 'unread' } : { type: 'read', throughTurn })
    return { ok: true }
  }

  async workspaceRename(workspaceId, title) {
    if (workspaceId === '' || title.trim() === '') throw new Error('工作区名称不能为空')
    if (this.ctx.workspaceRegistry.list().some((candidate) => candidate.id !== workspaceId && candidate.title === title.trim())) {
      throw new Error(`工作区名称「${title.trim()}」已存在`)
    }
    const workspace = this.ctx.workspaceRegistry.get(workspaceId)
    if (workspace === undefined) throw new Error('找不到该工作区')
    if (typeof workspace.setTitle === 'function') await workspace.setTitle(title.trim())
    else if (typeof this.ctx.workspaceRegistry.rename === 'function') await this.ctx.workspaceRegistry.rename(workspaceId, title.trim())
    else throw new Error('当前 DSH 版本不支持重命名工作区')
    return { ok: true }
  }

  async workspaceDelete(workspaceId) {
    if (workspaceId === '') throw new Error('缺少工作区 id')
    await this.ctx.workspaceRegistry.delete(workspaceId)
    return { deleted: true }
  }

  async workspaceArchiveAll(workspaceId) {
    if (workspaceId === '') throw new Error('缺少工作区 id')
    const workspace = this.ctx.workspaceRegistry.get(workspaceId)
    if (workspace === undefined) throw new Error('找不到该工作区')
    const archived = [...(this.ctx.workspaceRegistry.archivedSessionIds ?? [])]
    const archiveSet = new Set(archived)
    const archivedNow = []
    for (const sessionId of workspace.sessionIds ?? []) {
      if (archiveSet.has(sessionId)) continue
      try {
        await this.ctx.workspaceRegistry.archiveSession(sessionId, {})
        archivedNow.push(sessionId)
      } catch (error) {
        if (error?.name === 'WorkspaceActiveSessionError') {
          const wrapped = new Error('工作区中还有正在运行的会话，请先停止它们再归档')
          wrapped.code = 'workspace/sessions-active'
          throw wrapped
        }
        throw error
      }
    }
    return { archived: archivedNow, archivedSessionIds: [...(this.ctx.workspaceRegistry.archivedSessionIds ?? [])] }
  }

  async sessionEvents(sessionId, maxMessages = 80) {
    const t0 = Date.now()
    const snapshot = await this.ctx.sessionQuery.readSession(sessionId)
    const t1 = Date.now()
    const messages = []
    for (const event of snapshot.events) {
      if (event.type !== 'user/message' && event.type !== 'assistant/message') continue
      if (event.type === 'user/message') {
        const msg = event.data?.message ?? event.data ?? {}
        const rawText = Array.isArray(msg.content) ? msg.content.filter((c) => c?.type === 'text').map((c) => c.text ?? '').join('\n') : String(msg.content ?? '')
        const clean = stripInjectedContext(rawText)
        if (clean === '') continue
        messages.push({ id: event.seq, role: 'user', text: clean, time: event.time })
        continue
      }
      const text = textOfMessage(event.data)
      if (text.trim() === '') continue
      messages.push({
        id: event.seq,
        role: 'assistant',
        text,
        time: event.time,
      })
    }
    const sliced = messages.slice(-Math.max(1, Math.min(400, Number(maxMessages) || 80)))
    const t2 = Date.now()
    const richItems = extractRichSessionItems(snapshot.events, Math.max(40, Number(maxMessages) * 3 || 240))
    const t3 = Date.now()
    let state = null
    try {
      state = await this.ctx.sessionController.state({ sessionId }, AbortSignal.timeout(8000))
    } catch {
      /* a cold session can still be read */
    }
    const t4 = Date.now()
    const titleSnapshot = await this.ctx.sessionQuery.readTitle(sessionId)
    const t5 = Date.now()
    const turns = extractTurnSpans(snapshot.events)
    const model = extractLastModel(snapshot.events)
    // Live composer facts from Session projections (model + reasoning effort,
    // current permission preset and its catalog). Absent on hosts that do not
    // publish them; the composer then falls back to plain text.
    let composer = null
    try {
      const state = await this.sessionComposerState(sessionId, { withOptions: true, timeoutMs: 4000 })
      if (state !== null) composer = state
    } catch { composer = null }
    this.lastSessionTiming = {
      at: Date.now(), sessionId,
      read: t1 - t0, messages: t2 - t1, extract: t3 - t2, state: t4 - t3, title: t5 - t4, total: t5 - t0,
    }
    return {
      sessionId,
      title: titleSnapshot?.title ?? '未命名会话',
      cwd: snapshot.session.cwd ?? '',
      messages: sliced,
      items: richItems,
      turns,
      model,
      ...(composer !== null && composer.model !== null ? { modelSelection: composer.model } : {}),
      ...(composer !== null && composer.permissions !== null ? { permissions: composer.permissions } : {}),
      ...(composer !== null && composer.permissionOptions !== null ? { permissionOptions: composer.permissionOptions } : {}),
      ...(composer !== null && composer.permissionDefault != null ? { permissionDefault: composer.permissionDefault } : {}),
      ...(composer !== null && Array.isArray(composer.modelGroups) ? { modelGroups: composer.modelGroups } : {}),
      ...(composer !== null && composer.defaultModel != null ? { defaultModel: composer.defaultModel } : {}),
      truncated: messages.length > sliced.length,
      state,
    }
  }

  /**
   * Optional host surfaces for the composer's model / permission controls.
   * Every lookup is late-bound: a profile without the corresponding plugin
   * simply returns null instead of taking the remote view down with it.
   */
  hostService(name) {
    try { return this.ctx.get?.(name) ?? null } catch { return null }
  }

  /** Normalize the live model catalog into the shape the composer renders. */
  async modelCatalog(sessionId, override) {
    const modelController = this.hostService('modelController')
    if (modelController === undefined || modelController === null || typeof modelController.catalog !== 'function') return null
    let catalog
    try { catalog = await modelController.catalog() } catch { return null }
    if (!catalog || !Array.isArray(catalog.groups)) return null
    const groups = catalog.groups
      .filter((group) => group && typeof group.id === 'string' && Array.isArray(group.models))
      .map((group) => ({
        id: group.id,
        name: typeof group.name === 'string' ? group.name : group.id,
        models: group.models
          .filter((model) => model && typeof model.id === 'string')
          .map((model) => ({
            id: model.id,
            name: typeof model.name === 'string' && model.name !== '' ? model.name : model.id,
            ...(typeof model.description === 'string' ? { description: model.description } : {}),
            ...(model.badge && typeof model.badge === 'object'
              ? { badge: { ...(typeof model.badge.text === 'string' ? { text: model.badge.text } : {}), ...(typeof model.badge.tone === 'string' ? { tone: model.badge.tone } : {}) } }
              : {}),
            ...(model.reasoning && typeof model.reasoning === 'object' && Array.isArray(model.reasoning.efforts)
              ? { reasoning: {
                efforts: model.reasoning.efforts
                  .filter((effort) => effort && typeof effort.id === 'string')
                  .map((effort) => ({ id: effort.id, name: typeof effort.name === 'string' && effort.name !== '' ? effort.name : effort.id, ...(typeof effort.description === 'string' ? { description: effort.description } : {}) })),
                ...(typeof model.reasoning.defaultEffort === 'string' ? { defaultEffort: model.reasoning.defaultEffort } : {}),
              } }
              : {}),
          })),
      }))
      .filter((group) => group.models.length > 0)
    const defaultModel = catalog.default && typeof catalog.default.provider === 'string' && typeof catalog.default.model === 'string'
      ? { provider: catalog.default.provider, model: catalog.default.model, ...(typeof catalog.default.reasoningEffort === 'string' ? { reasoningEffort: catalog.default.reasoningEffort } : {}) }
      : null
    if (override !== undefined && override !== null) return { groups, defaultModel, current: null }
    const session = await this.sessionComposerState(sessionId)
    return { groups, defaultModel, current: session?.model ?? null, permissions: session?.permissions ?? null, permissionOptions: session?.permissionOptions ?? null }
  }

  /**
   * Current session's composer facts: model selection + permission preset.
   * Both ride on Session projections, so a cold session is read without
   * starting a turn. Returns null when this host publishes no such projections.
   */
  async sessionComposerState(sessionId, options = {}) {
    const result = { model: null, permissions: null, permissionOptions: null }
    let projection
    try {
      const value = await this.ctx.sessionController.projections({ sessionId }, AbortSignal.timeout(options.timeoutMs ?? 6000))
      if (value && value.values && typeof value.values === 'object') projection = value.values
    } catch { return options.withOptions === true ? result : null }
    if (projection === undefined) return options.withOptions === true ? result : null
    const selection = projection.modelSelection
    if (selection && typeof selection === 'object') {
      const pick = (sel) => (sel && typeof sel.provider === 'string' && typeof sel.model === 'string'
        ? { provider: sel.provider, model: sel.model, ...(typeof sel.reasoningEffort === 'string' ? { reasoningEffort: sel.reasoningEffort } : {}) }
        : null)
      result.model = pick(selection.next) ?? pick(selection.lastUsed)
    }
    const permissions = projection.permissions
    if (permissions && typeof permissions === 'object' && typeof permissions.currentValue === 'string') {
      result.permissions = { currentValue: permissions.currentValue }
    }
    if (options.withOptions === true) {
      const service = this.hostService('permissionPresets')
      if (service !== null && typeof service.catalog === 'function') {
        try {
          const catalog = service.catalog()
          if (catalog && Array.isArray(catalog.options)) {
            result.permissionOptions = catalog.options
              .filter((option) => option && typeof option.value === 'string')
              .map((option) => ({
                value: option.value,
                name: typeof option.name === 'string' && option.name !== '' ? option.name : option.value,
                ...(typeof option.description === 'string' ? { description: option.description } : {}),
              }))
            result.permissionDefault = typeof catalog.defaultPreset === 'string' ? catalog.defaultPreset : null
          }
        } catch { /* catalog unavailable: the chip simply stays hidden */ }
      }
      // Model directory for the composer's model menu (provider groups + efforts).
      try {
        const catalog = await this.modelCatalog(sessionId, { model: null })
        if (catalog !== null) {
          result.modelGroups = catalog.groups
          if (catalog.defaultModel !== null) result.defaultModel = catalog.defaultModel
        }
      } catch { /* the chip still shows the plain model label */ }
    }
    return result
  }

  /**
   * Switch the model (and optional reasoning effort) of the current session.
   * Host `session.selectModel` is the documented path — the same call the
   * native composer's model seat makes. It also updates the deployment
   * default in the background; the status line next to the chip says so.
   */
  async sessionModels(sessionId, provider, model, reasoningEffort) {
    const controller = this.ctx.sessionController
    if (controller === undefined || typeof controller.selectModel !== 'function') {
      return { ok: false, error: '当前宿主不支持切换模型' }
    }
    const request = { sessionId, provider: String(provider ?? ''), model: String(model ?? '') }
    if (typeof reasoningEffort === 'string' && reasoningEffort !== '') request.reasoningEffort = reasoningEffort
    try {
      const value = await controller.selectModel(request, AbortSignal.timeout(12_000))
      return { ok: true, selected: value?.selected ?? { provider: request.provider, model: request.model, ...(request.reasoningEffort ? { reasoningEffort: request.reasoningEffort } : {}) } }
    } catch (error) {
      return { ok: false, error: String(error?.message ?? error) }
    }
  }

  /**
   * Switch the permission preset of one live session. The host's own
   * `/permission <preset>` command is the single write path the desktop
   * picker uses, so risk gates / projection pushes / policy notices stay
   * identical. Returns { ok, error } instead of throwing so the caller can
   * show the host's refusal reason verbatim.
   */
  async sessionPermission(sessionId, preset) {
    const name = String(preset ?? '').trim()
    if (name === '') return { ok: false, error: '需要预设名称' }
    const controller = this.ctx.sessionController
    if (controller === undefined || typeof controller.resolveAgent !== 'function') {
      return { ok: false, error: '当前宿主不支持切换权限预设' }
    }
    const resolved = await controller.resolveAgent(sessionId)
    if (!resolved || resolved.agent === undefined) {
      return { ok: false, error: resolved?.error?.message ?? '会话未就绪' }
    }
    const commands = this.hostService('commands')
    if (commands === null || typeof commands.execute !== 'function') {
      return { ok: false, error: '当前宿主没有命令注册表，无法切换权限预设' }
    }
    const execution = await commands.execute(resolved.agent, `/permission ${name}`, [], AbortSignal.timeout(12_000))
    if (execution === undefined) return { ok: false, error: '当前宿主没有 /permission 命令' }
    const kind = execution.result?.kind
    if (kind !== 'success') return { ok: false, error: execution.result?.text ?? '权限预设切换失败' }
    const state = await this.sessionComposerState(sessionId)
    return { ok: true, preset: state?.permissions?.currentValue ?? name }
  }

  /** Cancel the active turn of one session (native blue button → stop square). */
  async sessionStop(sessionId) {
    await this.ctx.sessionController.cancel({ sessionId }, AbortSignal.timeout(10_000))
    return { accepted: true }
  }

  async sessionPrompt(sessionId, text, mode = 'queue', modelSelection) {
    if (modelSelection && typeof modelSelection.provider === 'string' && typeof modelSelection.model === 'string') {
      const applied = await this.sessionModels(sessionId, modelSelection.provider, modelSelection.model, modelSelection.reasoningEffort)
      if (applied.ok !== true) throw new Error(applied.error ?? '模型切换失败')
    }
    const content = [{ type: 'text', text: String(text ?? '') }]
    await this.ctx.sessionController.prompt({
      requestId: `device-bridge-${randomUUID()}`,
      sessionId,
      mode: mode === 'steer' ? 'steer' : 'queue',
      content,
    }, AbortSignal.timeout(60_000))
    return { accepted: true }
  }

  async sessionCreate({ workspaceId, cwd, text, agentPreset, modelSelection, permission } = {}) {
    const created = await this.ctx.sessionController.create({
      ...(workspaceId === undefined || workspaceId === null ? {} : { workspaceId }),
      ...(cwd === undefined || cwd === null || cwd === '' ? {} : { cwd }),
      ...(agentPreset === undefined || agentPreset === null ? {} : { agentPreset }),
    })
    // Before the first prompt so the opening turn already uses the picked
    // model / permission preset (the desktop seat behaves the same way).
    if (modelSelection && typeof modelSelection.provider === 'string' && typeof modelSelection.model === 'string') {
      try { await this.sessionModels(created.sessionId, modelSelection.provider, modelSelection.model, modelSelection.reasoningEffort) } catch { /* keep creating */ }
    }
    if (typeof permission === 'string' && permission !== '') {
      try { await this.sessionPermission(created.sessionId, permission) } catch { /* keep creating */ }
    }
    if (typeof text === 'string' && text.trim() !== '') {
      await this.sessionPrompt(created.sessionId, text, 'queue')
    }
    return { sessionId: created.sessionId }
  }

  #allowedRoot(root) {
    const resolved = path.resolve(String(root ?? ''))
    return this.ctx.workspaceRegistry.list().some((workspace) => { const p = workspaceMainDirectory(this.ctx.workspaceRegistry, workspace); return p !== '' && isInside(p, resolved) })
  }

  #ignored(name) {
    return this.store.settings.fileIgnore.includes(name)
  }

  async filesList(root, relative = '') {
    if (!this.#allowedRoot(root)) throw new Error('只能浏览已登记工作区内的文件')
    const base = path.resolve(root)
    const target = path.resolve(base, relative === '' ? '.' : relative)
    if (!isInside(base, target)) throw new Error('路径越界')
    const entries = await fs.promises.readdir(target, { withFileTypes: true })
    const items = []
    for (const entry of entries) {
      if (this.#ignored(entry.name)) continue
      const full = path.join(target, entry.name)
      let size = 0
      let mtime = 0
      try {
        const stat = await fs.promises.stat(full)
        size = stat.size
        mtime = stat.mtimeMs
      } catch {
        /* dangling link */
      }
      items.push({
        name: entry.name,
        path: path.relative(base, full).split(path.sep).join('/'),
        dir: entry.isDirectory(),
        size,
        mtime,
      })
    }
    items.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name))
    return { root: base, path: path.relative(base, target).split(path.sep).join('/'), items }
  }

  async filesRead(root, relative, maxBytes = 256 * 1024) {
    if (!this.#allowedRoot(root)) throw new Error('只能读取已登记工作区内的文件')
    const base = path.resolve(root)
    const target = path.resolve(base, relative)
    if (!isInside(base, target)) throw new Error('路径越界')
    const stat = await fs.promises.stat(target)
    if (!stat.isFile()) throw new Error('不是文件')
    const limit = Math.max(1, Math.min(Number(maxBytes) || 256 * 1024, MAX_READ_BYTES))
    const handle = await fs.promises.open(target, 'r')
    try {
      const buffer = Buffer.alloc(Math.min(stat.size, limit))
      await handle.read(buffer, 0, buffer.length, 0)
      return {
        path: relative,
        size: stat.size,
        truncated: stat.size > buffer.length,
        data: buffer.toString('base64'),
      }
    } finally {
      await handle.close()
    }
  }

  async filesChunk(root, relative, offset = 0, length = MAX_FILE_CHUNK) {
    if (!this.#allowedRoot(root)) throw new Error('只能读取已登记工作区内的文件')
    const base = path.resolve(root)
    const target = path.resolve(base, relative)
    if (!isInside(base, target)) throw new Error('路径越界')
    const stat = await fs.promises.stat(target)
    if (!stat.isFile()) throw new Error('不是文件')
    const start = Math.max(0, Number(offset) || 0)
    const size = Math.max(1, Math.min(Number(length) || MAX_FILE_CHUNK, MAX_FILE_CHUNK))
    const handle = await fs.promises.open(target, 'r')
    try {
      const buffer = Buffer.alloc(Math.min(size, Math.max(0, stat.size - start)))
      await handle.read(buffer, 0, buffer.length, start)
      return { data: buffer.toString('base64'), offset: start, size: stat.size }
    } finally {
      await handle.close()
    }
  }

  async filesManifest(root) {
    if (!this.#allowedRoot(root)) throw new Error('只能读取已登记工作区内的文件')
    const base = path.resolve(root)
    const files = []
    let total = 0
    const maxFiles = Number(this.store.settings.maxPullFiles) || 4000
    const maxBytes = Number(this.store.settings.maxPullBytes) || 128 * 1024 * 1024

    const walk = async (dir) => {
      if (files.length >= maxFiles || total >= maxBytes) return
      const entries = await fs.promises.readdir(dir, { withFileTypes: true })
      for (const entry of entries) {
        if (files.length >= maxFiles || total >= maxBytes) return
        if (this.#ignored(entry.name)) continue
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          await walk(full)
        } else if (entry.isFile()) {
          const stat = await fs.promises.stat(full)
          if (total + stat.size > maxBytes) return
          total += stat.size
          files.push({
            path: path.relative(base, full).split(path.sep).join('/'),
            size: stat.size,
            mtime: stat.mtimeMs,
          })
        }
      }
    }
    await walk(base)
    return { root: base, files, totalBytes: total, truncated: files.length >= maxFiles || total >= maxBytes }
  }

  async engramOrigin() {
    const webServer = this.webServer ?? this.ctx.webServer ?? this.ctx.get?.('webServer')
    return webServer?.getOrigin?.() ?? null
  }

  async engramAvailable(force = false) {
    if (!force && Date.now() - this.engramCache.at < 30_000) return this.engramCache.available
    if (this.ctx.tools?.get?.('engram_export') !== undefined && this.ctx.tools?.get?.('engram_import') !== undefined) {
      this.engramCache = { at: Date.now(), available: true }
      return true
    }
    const origin = await this.engramOrigin()
    if (origin === null) return false
    try {
      const response = await fetch(`${origin}/api/engram/health?scope=user`, {
        signal: AbortSignal.timeout(4000),
      })
      this.engramCache = { at: Date.now(), available: response.ok }
      return response.ok
    } catch {
      this.engramCache = { at: Date.now(), available: false }
      return false
    }
  }

  async memoryExport(scopes = this.store.settings.memoryScopes) {
    const exportTool = this.ctx.tools?.get?.('engram_export')
    if (exportTool !== undefined) {
      const out = {}
      for (const scope of scopes) {
        const result = await exportTool.execute({ scope, format: 'json' }, {})
        const match = String(result?.text ?? '').match(/(\/[^\s()]+\.json)/)
        const directory = path.join(dshHome(), 'engram', 'exports')
        let file = match?.[1]
        if (file === undefined) {
          try {
            const names = (await fs.promises.readdir(directory))
              .filter((name) => name.startsWith(`engram-${scope}-`) && name.endsWith('.json'))
              .sort()
            file = names.length === 0 ? undefined : path.join(directory, names[names.length - 1])
          } catch {
            file = undefined
          }
        }
        if (file === undefined) throw new Error(`导出 ${scope} 记忆失败：找不到导出文件`)
        out[scope] = JSON.parse(await fs.promises.readFile(file, 'utf8'))
      }
      return { exportedAt: Date.now(), scopes: out }
    }
    const origin = await this.engramOrigin()
    if (origin === null) throw new Error('本机没有可用的 Web 服务')
    const out = {}
    for (const scope of scopes) {
      const response = await fetch(`${origin}/api/engram/export?scope=${encodeURIComponent(scope)}&format=json`, {
        signal: AbortSignal.timeout(20_000),
      })
      if (!response.ok) throw new Error(`导出 ${scope} 记忆失败：HTTP ${response.status}`)
      out[scope] = await response.json()
    }
    return { exportedAt: Date.now(), scopes: out }
  }

  async memoryImport(scope, data) {
    const importTool = this.ctx.tools?.get?.('engram_import')
    if (importTool !== undefined) {
      const directory = path.join(dshHome(), 'device-bridge', 'tmp')
      await fs.promises.mkdir(directory, { recursive: true, mode: 0o700 })
      const file = path.join(directory, `import-${scope}-${randomUUID()}.json`)
      await fs.promises.writeFile(file, JSON.stringify(data, null, 2), { mode: 0o600 })
      try {
        return await importTool.execute({ path: file, scope, format: 'json', dryRun: false }, {})
      } finally {
        await fs.promises.rm(file, { force: true })
      }
    }
    const origin = await this.engramOrigin()
    if (origin === null) throw new Error('本机没有可用的 Web 服务')
    const response = await fetch(`${origin}/api/engram/import`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ scope, data }),
      signal: AbortSignal.timeout(60_000),
    })
    const body = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(body.error ?? `导入 ${scope} 记忆失败：HTTP ${response.status}`)
    return body
  }

  /** Pull both configured memory scopes from a peer into this machine. */
  async pullMemory(peerId, scopes = this.store.settings.memoryScopes) {
    const remote = await this.call(peerId, 'memory.export', { scopes }, 90_000)
    const report = {}
    for (const scope of scopes) {
      const payload = remote?.scopes?.[scope]
      if (payload === undefined) continue
      try {
        report[scope] = await this.memoryImport(scope, payload)
      } catch (error) {
        report[scope] = { error: String(error?.message ?? error) }
      }
    }
    return { direction: 'pull', scopes: report }
  }

  /** Push this machine's memory scopes to a peer. */
  async pushMemory(peerId, scopes = this.store.settings.memoryScopes) {
    const local = await this.memoryExport(scopes)
    const report = {}
    for (const scope of scopes) {
      try {
        report[scope] = await this.call(peerId, 'memory.import', { scope, data: local.scopes[scope] }, 90_000)
      } catch (error) {
        report[scope] = { error: String(error?.message ?? error) }
      }
    }
    return { direction: 'push', scopes: report }
  }

  /** Copy one remote workspace into a local mirror directory. */
  async pullWorkspace(peerId, workspaceId) {
    const peer = this.store.peer(peerId)
    if (peer === undefined) throw new Error('设备未配对')
    const remote = await this.call(peerId, 'workspaces.list', {}, 60_000)
    const list = Array.isArray(remote.workspaces) ? remote.workspaces : remote.workspaces?.workspaces ?? []
    const workspace = list.find((item) => item.id === workspaceId)
    if (workspace === undefined) throw new Error('对方没有这个工作区')
    const manifest = await this.call(peerId, 'files.manifest', { root: workspace.path }, 120_000)
    const destination = path.join(
      this.store.mirrorRoot,
      `${safeName(peer.name)}-${peer.id.slice(-6)}`,
      safeName(workspace.title),
    )
    await fs.promises.mkdir(destination, { recursive: true })
    let written = 0
    let bytes = 0
    for (const file of manifest.files ?? []) {
      const target = path.join(destination, file.path)
      if (!isInside(destination, target)) continue
      await fs.promises.mkdir(path.dirname(target), { recursive: true })
      const handle = await fs.promises.open(target, 'w')
      try {
        let offset = 0
        while (offset < file.size) {
          const chunk = await this.call(peerId, 'files.chunk', {
            root: workspace.path,
            path: file.path,
            offset,
            length: MAX_FILE_CHUNK,
          }, 60_000)
          const buffer = Buffer.from(chunk.data, 'base64')
          if (buffer.length === 0) break
          await handle.write(buffer, 0, buffer.length, offset)
          offset += buffer.length
          bytes += buffer.length
        }
      } finally {
        await handle.close()
      }
      written += 1
    }
    return {
      peerId,
      workspaceId,
      workspaceTitle: workspace.title,
      destination,
      files: written,
      bytes,
      truncated: manifest.truncated === true,
    }
  }

  /**
   * Make one remote workspace visible in the normal DSH sidebar by creating a
   * local workspace record over its mirror directory. The title carries the
   * device name so a fused list stays readable at a glance.
   */
  async fusePeerWorkspaces(peerId, workspaces = []) {
    const peer = this.store.peer(peerId)
    if (peer === undefined) return []
    const out = []
    for (const remote of workspaces) {
      if (remote === null || typeof remote !== 'object' || typeof remote.title !== 'string') continue
      const destination = path.join(
        this.store.mirrorRoot,
        `${safeName(peer.name)}-${peer.id.slice(-6)}`,
        safeName(remote.title),
      )
      try {
        await fs.promises.mkdir(destination, { recursive: true })
        const title = `${peer.name} · ${remote.title}`
        const workspace = await this.ctx.workspaceRegistry.create(destination, title)
        if (workspace.title !== title) await workspace.setTitle(title)
        this.store.addMirror({
          peerId,
          remoteWorkspaceId: remote.id,
          workspaceId: workspace.id,
          path: destination,
          title,
          fusedAt: Date.now(),
        })
        out.push({ workspaceId: workspace.id, path: workspaceMainDirectory(this.ctx.workspaceRegistry, workspace) || destination, title })
      } catch (error) {
        this.logger.warn?.(`[device-bridge] cannot fuse workspace ${remote.title}: ${error?.message ?? error}`)
      }
    }
    return out
  }

  async autoFuse() {
    if (!this.store.settings.autoFuse) return
    for (const peer of this.store.peers) {
      if (Date.now() - (peer.lastSeenAt ?? 0) > 120_000) continue
      try {
        const remote = await this.call(peer.id, 'workspaces.list', {}, 20_000)
        await this.fusePeerWorkspaces(peer.id, remote.workspaces ?? [])
      } catch {
        /* offline peers are expected; the next pass retries */
      }
    }
  }

  async unfusePeer(peerId) {
    for (const mirror of this.store.removeMirrorsOfPeer(peerId)) {
      try {
        await this.ctx.workspaceRegistry.delete(mirror.workspaceId)
      } catch {
        /* a mirror the user already deleted is fine */
      }
    }
  }

  /** Test/repair helper: remove every mirror workspace record this plugin made. */
  async cleanMirrors() {
    const records = this.ctx.workspaceRegistry.list().filter((workspace) => { const p = workspaceMainDirectory(this.ctx.workspaceRegistry, workspace); return p !== '' && isInside(this.store.mirrorRoot, p) })
    for (const workspace of records) {
      try {
        await this.ctx.workspaceRegistry.delete(workspace.id)
      } catch {
        /* already gone */
      }
    }
    this.store.state.mirrors = []
    this.store.save()
    return { removed: records.length }
  }

  /**
   * Hand a local session's recent context to a new session on the peer. This is
   * the hive-style "ask the other machine to take over" path.
   */
  /**
   * Find a local workspace by id or exact/fuzzy title. Returns { match, candidates }.
   */
  findLocalWorkspace({ workspaceId, workspace }) {
    const list = this.localWorkspaceIndexCache?.data ?? null
    return { list }
  }

  async #resolveLocalWorkspace(params) {
    const local = await this.localWorkspaces()
    const list = Array.isArray(local.workspaces) ? local.workspaces : []
    const wid = String(params.workspaceId ?? '').trim()
    if (wid !== '') {
      const byId = list.find((w) => String(w.id) === wid)
      if (byId !== undefined) return { match: byId, available: list }
    }
    const query = String(params.workspace ?? '').trim().toLowerCase()
    if (query !== '') {
      const exact = list.find((w) => String(w.title).toLowerCase() === query)
        ?? list.find((w) => String(w.id).toLowerCase() === query)
      if (exact !== undefined) return { match: exact, available: list }
      const partial = list.filter((w) => String(w.title).toLowerCase().includes(query) || query.includes(String(w.title).toLowerCase()))
      if (partial.length === 1) return { match: partial[0], available: list }
      if (partial.length > 1) return { match: null, ambiguous: partial, available: list }
    }
    return { match: null, available: list }
  }

  /** Build a prompt for a collection session inside the target workspace. */
  buildWorkspaceQueryPrompt(query, requester) {
    const origin = requester ?? '用户当前对话'
    return [
      `收到一项来自「${origin}」的资料查询请求，请在你当前所在的这个工作区目录内收集资料并作答。`,
      '',
      `查询问题：${query}`,
      '',
      '要求：',
      '1. 只读且高效：优先读取这个工作区里的 README、说明文档、配置清单、部署记录等核心文件（先 ls/grep 定位，通常 2~5 次文件/命令读取就够），不要大范围遍历无关目录、不要修改任何文件、不要安装依赖或启动服务。',
      '2. 尽快给出结论：一旦拿到足够依据就直接输出最终结果（分点的精炼摘要，附关键文件路径作为依据），不要反复验证细节；找不到的内容直接说明未找到，不要编造。',
      '3. 重要：不要调用任何跨设备工具（如 workspace_query、workspace_catalog、device_* 等），只查当前这台电脑、当前工作区目录里的资料。',
    ].join('\n')
  }

  /**
   * Collect information from one local workspace in a freshly created session.
   * Never delegates further via cross-device tools; returns the assistant's answer.
   */
  async collectWorkspaceQuery(params = {}, opts = {}) {
    const startedAt = Date.now()
    const query = String(params.query ?? params.question ?? '').trim()
    if (query === '') throw new Error('请提供要查询的问题（query）')
    const { match, ambiguous, available } = await this.#resolveLocalWorkspace(params)
    if (match === undefined || match === null) {
      const names = (ambiguous ?? available ?? []).map((w) => w.title)
      const err = new Error(
        (ambiguous && ambiguous.length > 1 ? '匹配到多个工作区，请更精确地指定工作区名' : '这台电脑上没有找到名为「' + String(params.workspace ?? params.workspaceId ?? '') + '」的工作区')
        + (names.length > 0 ? `。可用工作区：${names.join('、')}` : '（本机暂无工作区）'),
      )
      err.code = ambiguous && ambiguous.length > 1 ? 'workspace/ambiguous' : 'workspace/not-found'
      throw err
    }

    const timeoutMs = Math.min(Math.max(Number(params.timeoutMs) || 240_000, 15_000), 600_000)
    const short = query.length > 36 ? `${query.slice(0, 36)}…` : query
    const created = await this.sessionCreate({ workspaceId: match.id })
    const sessionId = created.sessionId
    const deviceName = this.store.device.name ?? os.hostname()
    try { await this.sessionRename(sessionId, `资料查询 · ${short}`) } catch { /* title is best-effort */ }

    // Read cursor before prompting so only this query's answer is collected.
    let afterSeq = -1
    try {
      const st = await this.ctx.sessionController.state({ sessionId }, AbortSignal.timeout(10_000))
      if (typeof st?.cursor === 'number') afterSeq = st.cursor
    } catch { /* fresh session has no events */ }

    const promptText = this.buildWorkspaceQueryPrompt(query, opts.remotePeerId !== undefined ? `远程设备 ${opts.remotePeerId} 上的 Agent` : '用户当前对话的 Agent')
    await this.sessionPrompt(sessionId, promptText, 'queue')

    // Small grace window so the just-queued turn transitions into running state.
    await new Promise((resolve) => setTimeout(resolve, 1500))
    const result = await this.#awaitSessionAnswer(sessionId, afterSeq, timeoutMs)
    return {
      ok: true,
      deviceId: this.store.device.id,
      deviceName,
      workspaceId: match.id,
      workspaceTitle: match.title,
      workspacePath: match.path ?? '',
      sessionId,
      sessionTitle: `资料查询 · ${short}`,
      reason: result.reason,
      partial: result.partial === true,
      answer: result.answer,
      durationMs: Date.now() - startedAt,
    }
  }

  /** Wait for a Session turn to finish and return its final assistant reply. */
  async #awaitSessionAnswer(sessionId, afterSeq, timeoutMs) {
    const startAt = Date.now()
    const deadline = startAt + timeoutMs
    let sawRunning = false
    let idleStreak = 0
    let lastTexts = []
    const collectAssistantTexts = (messages) => {
      // Keep assistant messages produced after the query was submitted (plus a 5s clock-skew grace).
      const minTime = startAt - 10_000
      const list = (messages ?? []).filter((m) => m.role === 'assistant' && String(m.text ?? '').trim() !== '' && Number(m.time ?? 0) >= minTime)
      return list.map((m) => String(m.text).trim())
    }

    while (Date.now() < deadline) {
      try {
        const st = await this.ctx.sessionController.state({ sessionId }, AbortSignal.timeout(8000))
        const running = st?.running === true
        if (running) { sawRunning = true; idleStreak = 0 } else idleStreak += 1
        const ev = await this.sessionEvents(sessionId, 30)
        const texts = collectAssistantTexts(ev.messages)
        if (texts.length > 0) lastTexts = texts
        // Settle only when the session is idle and has stayed idle across two consecutive polls
        // (avoids returning an interim message between tool calls), and we have at least one reply.
        const settled = (sawRunning && !running && idleStreak >= 2) || (!sawRunning && !running && idleStreak >= 3 && Date.now() - startAt > 10_000 && lastTexts.length > 0)
        if (settled && lastTexts.length > 0) {
          return { reason: 'idle', partial: false, answer: lastTexts.slice(-1).join('\n\n') }
        }
        // If input is required (approval/question blocked), return promptly so caller is informed.
        const pendingKind = st?.pendingInput?.length > 0 ? 'input' : ''
        if (pendingKind && lastTexts.length > 0 && idleStreak >= 2) {
          return { reason: 'input-required', partial: true, answer: lastTexts.slice(-1)[0] }
        }
      } catch { /* transient observation error; retry on next tick */ }
      await new Promise((resolve) => setTimeout(resolve, 2500))
    }
    return {
      reason: 'timeout',
      partial: true,
      answer: lastTexts.length > 0
        ? lastTexts.slice(-1)[0]
        : '（超时前该工作区的收集会话仍在执行工具调用，暂未生成最终回复。已把它的会话 ID 一并返回，稍后可打开该会话查看完整结果，或稍后基于同一工作区继续追问。）',
    }
  }

  /**
   * Workspace query across local machine or a paired remote device.
   * If peerId/peer is omitted or 'local' or matches this machine, runs locally;
   * otherwise sends encrypted RPC to the target device so that device creates
   * the session in ITS matching workspace and collects the materials there.
   */
  async workspaceQuery(params = {}) {
    const peerRef = String(params.peerId ?? params.peer ?? '').trim()
    const localName = String(this.store.device.name ?? '').toLowerCase()
    const isLocal = peerRef === '' || peerRef.toLowerCase() === 'local' || peerRef === this.store.device.id || peerRef.toLowerCase() === localName
    if (isLocal) {
      return this.collectWorkspaceQuery(params, { requesterName: '本机会话 Agent' })
    }
    // Match paired peer by id or by name (case-insensitive exact / prefix).
    let peer = this.store.peer(peerRef)
    if (peer === undefined) {
      const lower = peerRef.toLowerCase()
      const matches = this.store.peers.filter((p) => String(p.name).toLowerCase().includes(lower))
      if (matches.length === 1) peer = matches[0]
    }
    if (peer === undefined) {
      throw new Error(`没有找到设备「${peerRef}」。可用设备：本机、${this.store.peers.map((p) => p.name).join('、') || '（暂无已配对设备）'}`)
    }
    const timeoutMs = Math.min(Math.max(Number(params.timeoutMs) || 240_000, 15_000), 600_000)
    return this.call(peer.id, 'workspace.query', { ...params, timeoutMs }, Math.min(timeoutMs + 45_000, 540_000))
  }

  /** List all workspaces available for query on this machine and online peers. */
  async workspaceCatalog() {
    const local = await this.localWorkspaces()
    const entries = (local.workspaces ?? []).map((w) => ({
      deviceId: this.store.device.id,
      deviceName: this.store.device.name ?? '本机',
      peerRef: 'local',
      isLocal: true,
      workspaceId: w.id,
      workspaceTitle: w.title,
      path: w.path ?? '',
      sessionCount: (w.sessions ?? []).length,
    }))
    for (const peer of this.store.peers) {
      if (!peer.online) continue
      try {
        const remote = await this.call(peer.id, 'workspaces.list', {}, 8000)
        for (const w of remote.workspaces ?? []) {
          entries.push({
            deviceId: peer.id,
            deviceName: peer.name,
            peerRef: peer.id,
            isLocal: false,
            workspaceId: w.id,
            workspaceTitle: w.title,
            path: w.path ?? '',
            sessionCount: (w.sessions ?? []).length,
          })
        }
      } catch { /* offline between checks */ }
    }
    return { localDeviceId: this.store.device.id, localDeviceName: this.store.device.name, workspaces: entries }
  }

  async handoff(peerId, sessionId, targetWorkspaceId, instruction = '') {
    const local = await this.sessionEvents(sessionId, 40)
    const transcript = local.messages
      .map((message) => `${message.role === 'user' ? '用户' : '助手'}：${message.text}`)
      .join('\n\n')
    const prompt = [
      '这是一段从另一台电脑接力过来的会话。请先阅读上下文，然后继续协助；如果没有额外指示，就总结当前进展并给出下一步。',
      '',
      `来源会话：${local.title}`,
      `来源目录：${local.cwd}`,
      '',
      '--- 会话上下文 ---',
      transcript.slice(-24_000),
      '--- 上下文结束 ---',
      instruction.trim() === '' ? '' : `\n接力指示：${instruction.trim()}`,
    ].join('\n')
    const created = await this.call(peerId, 'sessions.create', {
      workspaceId: targetWorkspaceId,
      text: prompt,
    }, 90_000)
    return { peerId, sessionId: created.sessionId, sourceSessionId: sessionId }
  }
}
