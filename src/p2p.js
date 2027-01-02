/**
 * Optional WebRTC data-channel transport.
 *
 * The relay is only a signaling path: once ICE completes, RPC frames travel
 * directly between the two devices over an encrypted DTLS data channel. When
 * NAT prevents a direct candidate the bridge falls back to its HTTP relay, so
 * P2P is an upgrade rather than a prerequisite.
 *
 * `werift` is loaded dynamically so a profile that never establishes P2P does
 * not pay its startup cost and a missing optional dependency degrades to the
 * relay instead of failing the whole plugin.
 */

import net from 'node:net'

const P2P_CHANNEL = 'dsh-device-bridge'
const ICE_TIMEOUT_MS = 1_000
const OPEN_TIMEOUT_MS = 12_000
/**
 * WebRTC `connectionState: 'disconnected'` is a TRANSIENT state — ICE often
 * comes back to `connected` on its own (and werift does exactly that) after a
 * consent blip, a tailscale failover, or a short event-loop stall. Tearing the
 * channel down on the first `disconnected` made the UI bounce between P2P and
 * the fallback transport in a loop. Give ICE this grace window to recover;
 * `failed` / `closed` / data-channel close still tear down immediately.
 */
const DISCONNECT_GRACE_MS = 15_000
/**
 * Keep each tunnel data-channel message well below the SCTP message size that
 * werift reliably delivers (observed: ~22KB JSON messages silently dropped,
 * a 4122-byte tail arriving as the only chunk — the page then starts in the
 * middle of its HTML). 4KB raw → ~5.5KB JSON per message.
 */
const TUNNEL_CHUNK_BYTES = 4096

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitFor(predicate, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return true
    await sleep(120)
  }
  return predicate()
}

export class P2PManager {
  constructor({ bridge, store, logger = console }) {
    this.bridge = bridge
    this.store = store
    this.logger = logger
    this.connections = new Map()
    this.states = new Map()
    this.connecting = new Map()
    this.available = null
    this.timer = null
    /** peerId → { at, state, reason } last PC connection-state transition (diagnostics only). */
    this.stateTransitions = new Map()
    this.lastDropAt = 0
  }

  async load() {
    if (this.available !== null) return this.available
    try {
      this.werift = await import('werift')
      this.available = typeof this.werift.RTCPeerConnection === 'function'
    } catch (error) {
      this.available = false
      this.logger.warn?.(`[device-bridge] P2P unavailable: ${error?.message ?? error}`)
    }
    return this.available
  }

  iceServers() {
    const settings = this.store.settings
    const servers = []
    let stun = Array.isArray(settings.stunUrls) && settings.stunUrls.length > 0
      ? settings.stunUrls.filter((u) => !String(u).includes('google.com'))
      : []
    if (stun.length === 0) stun = ['stun:stun.qq.com:3478', 'stun:stun.mi.com:3478']
    for (const url of stun) servers.push({ urls: url })
    if (typeof settings.turnUrl === 'string' && settings.turnUrl !== '') {
      servers.push({
        urls: settings.turnUrl,
        username: settings.turnUsername ?? '',
        credential: settings.turnCredential ?? '',
      })
    }
    return servers
  }

  state(peerId) {
    return this.states.get(peerId) ?? 'off'
  }

  isOpen(peerId) {
    const entry = this.connections.get(peerId)
    return entry !== undefined && entry.channel.readyState === 'open'
  }

  /** True when a service-provider tunnel is configured: P2P should be kept warm aggressively. */
  get providerPreferred() {
    return this.bridge.providerUrls?.length > 0 || String(this.store.settings.providerUrl ?? '') !== ''
  }

  start() {
    if (this.timer !== null) return
    this.timer = setInterval(() => void this.#attemptAll(), 15_000)
    void this.#attemptAll()
  }

  /**
   * Kick a P2P attempt from the initiating side only (the lower device id avoids
   * WebRTC offer glare). Safe to call on every RPC: it is a no-op once open.
   */
  maybeInitiate(peerId) {
    if (this.isOpen(peerId) || this.connecting.has(peerId)) return
    const peer = this.store.peer(peerId)
    if (peer === undefined) return
    if (this.store.device.id >= peer.id) return
    void this.ensure(peerId).catch(() => {})
  }

  stop() {
    if (this.timer !== null) clearInterval(this.timer)
    this.timer = null
    for (const peerId of [...this.connections.keys()]) this.close(peerId)
  }

  async #attemptAll() {
    if (!(await this.load())) return
    for (const peer of this.store.peers) {
      if (peer.online === false) continue
      if (peer.lastSeenAt !== undefined && Date.now() - peer.lastSeenAt > 120_000) continue
      // The lower device id initiates, which avoids glare when both sides
      // discover the same peer at the same time.
      if (this.store.device.id >= peer.id) continue
      if (this.isOpen(peer.id) || this.connecting.has(peer.id)) continue
      void this.ensure(peer.id).catch(() => {})
    }
  }

  async ensure(peerId) {
    if (this.isOpen(peerId)) return true
    if (this.connecting.has(peerId)) return this.connecting.get(peerId)
    const promise = this.#connect(peerId)
      .catch((error) => {
        this.states.set(peerId, 'failed')
        throw error
      })
      .finally(() => this.connecting.delete(peerId))
    this.connecting.set(peerId, promise)
    return promise
  }

  async #connect(peerId) {
    if (!(await this.load())) throw new Error('P2P transport is unavailable')
    const peer = this.store.peer(peerId)
    if (peer === undefined) throw new Error('device is not paired')
    this.states.set(peerId, 'connecting')
    const pc = new this.werift.RTCPeerConnection({ iceServers: this.iceServers() })
    const channel = pc.createDataChannel(P2P_CHANNEL, { ordered: true })
    this.#wire(peerId, pc, channel)
    try {
      const offer = await pc.createOffer()
      await pc.setLocalDescription(offer)
      // Bounded ICE gathering: never block 5s on slow STUN replies. Once we have host candidates
      // (including Tailscale 100.x virtual LAN addresses) or one srflx candidate, proceed quickly.
      const iceStart = Date.now()
      while (pc.iceGatheringState !== 'complete' && Date.now() - iceStart < ICE_TIMEOUT_MS) {
        const sdp = pc.localDescription?.sdp ?? ''
        const hostCount = (sdp.match(/typ host /g) ?? []).length
        const hasTailscaleHost = sdp.includes(' 100.') && hostCount >= 2
        if (hostCount >= 2 || (hasTailscaleHost && sdp.includes('typ srflx'))) break
        await sleep(40)
      }
      const local = pc.localDescription
      // Call ONLY the signaling RPC over the current non-P2P transport so this
      // initial offer never loops back into `this.p2p.request()` recursively.
      const answer = await this.bridge.sendSignal(peerId, 'p2p.offer', { sdp: local })
      if (answer?.sdp === undefined) throw new Error('peer did not return a P2P answer')
      await pc.setRemoteDescription(new this.werift.RTCSessionDescription(answer.sdp))
      const opened = await waitFor(() => channel.readyState === 'open', OPEN_TIMEOUT_MS)
      if (!opened) throw new Error('P2P data channel did not open')
    } catch (error) {
      if (this.connections.get(peerId) !== undefined && !this.isOpen(peerId)) this.close(peerId)
      throw error
    }
    this.states.set(peerId, 'p2p')
    this.store.touchPeer(peerId, { transport: 'p2p' })
    return true
  }

  async handleOffer(peerId, params) {
    if (!(await this.load())) throw new Error('P2P transport is unavailable')
    this.states.set(peerId, 'connecting')
    const pc = new this.werift.RTCPeerConnection({ iceServers: this.iceServers() })
    pc.ondatachannel = (event) => {
      this.#wire(peerId, pc, event.channel)
    }
    try {
      await pc.setRemoteDescription(new this.werift.RTCSessionDescription(params.sdp))
      const answer = await pc.createAnswer()
      await pc.setLocalDescription(answer)
      // Bounded ICE gathering: never block 5s on slow STUN replies. Once we have host candidates
      // (including Tailscale 100.x virtual LAN addresses) or one srflx candidate, proceed quickly.
      const iceStart = Date.now()
      while (pc.iceGatheringState !== 'complete' && Date.now() - iceStart < ICE_TIMEOUT_MS) {
        const sdp = pc.localDescription?.sdp ?? ''
        const hostCount = (sdp.match(/typ host /g) ?? []).length
        const hasTailscaleHost = sdp.includes(' 100.') && hostCount >= 2
        if (hostCount >= 2 || (hasTailscaleHost && sdp.includes('typ srflx'))) break
        await sleep(40)
      }
      return { sdp: pc.localDescription }
    } catch (error) {
      try { await pc.close() } catch { /* ignore */ }
      if (this.states.get(peerId) === 'connecting') this.states.set(peerId, 'off')
      throw error
    }
  }

  #wire(peerId, pc, channel) {
    const previous = this.connections.get(peerId)
    const entry = { pc, channel, pending: new Map(), tunnels: new Map(), closed: false, graceTimer: null, lastState: pc.connectionState }
    this.connections.set(peerId, entry)
    // A fresh offer replaces the pairing's old connection. Retire the old one
    // quietly (its late handlers must not clobber the new entry's state).
    if (previous !== undefined && previous !== entry) this.#retire(previous)
    const cleanup = (reason = 'closed') => {
      if (entry.closed) return
      entry.closed = true
      if (entry.graceTimer !== null) { clearTimeout(entry.graceTimer); entry.graceTimer = null }
      const wasCurrent = this.connections.get(peerId) === entry
      if (wasCurrent) this.connections.delete(peerId)
      if (wasCurrent && this.states.get(peerId) === 'p2p') this.states.set(peerId, 'off')
      if (wasCurrent) {
        this.lastDropAt = Date.now()
        this.drops = this.drops ?? {}
        this.drops[peerId] = (this.drops[peerId] ?? 0) + 1
      }
      for (const reject of entry.pending.values()) reject(new Error('P2P connection closed'))
      entry.pending.clear()
      for (const tunnel of entry.tunnels.values()) {
        try { tunnel.socket?.destroy() } catch { /* already closed */ }
        try { tunnel.onClose?.() } catch { /* listener error */ }
      }
      entry.tunnels.clear()
    }
    pc.onconnectionstatechange = () => {
      const state = pc.connectionState
      if (entry.closed) return
      entry.lastState = state
      if (this.connections.get(peerId) === entry) {
        // record the transition for diagnostics (status(): p2pDetail.lastState)
        this.stateTransitions?.set(peerId, { at: Date.now(), state })
      }
      if (state === 'connected') {
        // ICE recovered from a transient disconnected — cancel the pending tear-down.
        if (entry.graceTimer !== null) { clearTimeout(entry.graceTimer); entry.graceTimer = null }
        this.states.set(peerId, 'p2p')
        this.store.touchPeer(peerId, { transport: 'p2p' })
        return
      }
      if (state === 'failed' || state === 'closed') { cleanup(state); this.#closeQuietly(pc, channel); return }
      if (state === 'disconnected') {
        if (entry.graceTimer !== null) return
        entry.graceTimer = setTimeout(() => {
          entry.graceTimer = null
          if (entry.closed) return
          if (pc.connectionState === 'connected') return
          // The link did not come back within the grace window: drop it.
          cleanup('disconnected-timeout')
          this.#closeQuietly(pc, channel)
        }, DISCONNECT_GRACE_MS)
        entry.graceTimer.unref?.()
      }
    }
    channel.onclose = () => cleanup('channel-close')
    channel.onerror = () => cleanup('channel-error')
    channel.onmessage = async (event) => {
      let message
      try {
        message = JSON.parse(String(event.data))
      } catch {
        return
      }
      if (message?.kind === 'tunnel-open' || message?.kind === 'tunnel-data' || message?.kind === 'tunnel-close') {
        this.#handleTunnelMessage(entry, message)
        return
      }
      if (message?.kind === 'response') {
        const pending = entry.pending.get(message.requestId)
        if (pending !== undefined) {
          entry.pending.delete(message.requestId)
          pending.resolve(message.envelope)
        }
        return
      }
      if (message?.kind === 'envelope') {
        try {
          const reply = await this.bridge.handleEnvelope(message.envelope, { transport: 'p2p' })
          if (reply !== undefined && channel.readyState === 'open') {
            // The caller correlates replies by its envelope.id (requestId key in
            // `request()` below), NOT by the inner RPC id of the returned envelope.
            channel.send(JSON.stringify({ kind: 'response', requestId: message.envelope.id, envelope: reply }))
          }
        } catch (error) {
          this.logger.warn?.(`[device-bridge] P2P frame failed: ${error?.message ?? error}`)
        }
      }
    }
    channel.onopen = () => {
      this.states.set(peerId, 'p2p')
      this.store.touchPeer(peerId, { transport: 'p2p' })
    }
    if (channel.readyState === 'open') {
      this.states.set(peerId, 'p2p')
      this.store.touchPeer(peerId, { transport: 'p2p' })
    }
  }

  /** Send one already-sealed envelope over the P2P channel and await its reply. */
  async request(peerId, envelope, timeoutMs = 30_000) {
    const entry = this.connections.get(peerId)
    if (entry === undefined || entry.channel.readyState !== 'open') {
      throw new Error('P2P channel is not open')
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        entry.pending.delete(envelope.id)
        reject(new Error('P2P request timed out'))
      }, timeoutMs)
      entry.pending.set(envelope.id, {
        resolve: (reply) => {
          clearTimeout(timer)
          resolve(reply)
        },
      })
      entry.channel.send(JSON.stringify({ kind: 'envelope', envelope }))
    })
  }

  /**
   * Open a raw TCP tunnel through this peer's open P2P channel. The only
   * permitted target is this bridge host's own loopback DSH Web listener:
   * the native-page proxy in the UI needs it so the remote's real web app
   * (HTTP + WebSocket, any path) can be served on a local origin.
   *
   * @param peerId paired peer whose channel carries the bytes.
   * @param target {host,port} loopback target on the peer side.
   * @param handlers onData(Buffer) / onClose() for bytes coming back.
   * @returns handle with write(Buffer) and end().
   */
  openTunnel(peerId, target, handlers = {}) {
    const entry = this.connections.get(peerId)
    if (entry === undefined || entry.channel.readyState !== 'open') throw new Error('P2P channel is not open')
    // The receiving side decides what a tunnel may reach (its own loopback DSH
    // web listener only). The initiator just names the byte stream.
    const tunnelId = `tun-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
    entry.tunnels.set(tunnelId, { onData: handlers.onData, onClose: handlers.onClose, socket: null })
    entry.channel.send(JSON.stringify({ kind: 'tunnel-open', tunnelId }))
    let ended = false
    const send = (payload) => {
      try { entry.channel.send(JSON.stringify(payload)) } catch { /* channel closing */ }
    }
    return {
      tunnelId,
      write(buffer) {
        if (ended) return
        const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer)
        // Keep each data-channel message small enough for SCTP / the mux.
        for (let offset = 0; offset < buf.length; offset += TUNNEL_CHUNK_BYTES) {
          send({ kind: 'tunnel-data', tunnelId, data: buf.subarray(offset, offset + TUNNEL_CHUNK_BYTES).toString('base64') })
        }
      },
      end() {
        if (ended) return
        ended = true
        send({ kind: 'tunnel-close', tunnelId })
        entry.tunnels.delete(tunnelId)
      },
    }
  }

  /**
   * Serve the peer-initiated side of a native-page tunnel: connect to our own
   * loopback web listener and relay its bytes back over the data channel.
   * The offer carries no target — the accepted destination is always fixed to
   * this host's DSH Web port (no SSRF to arbitrary local ports).
   */
  #handleTunnelMessage(entry, message) {
    const id = message.tunnelId
    if (typeof id !== 'string' || id === '') return
    if (message.kind === 'tunnel-open') {
      const allowed = typeof this.bridge.webTarget === 'function' ? this.bridge.webTarget() : null
      if (allowed === null) return
      if (entry.tunnels.has(id)) return
      const socket = net.connect({ host: allowed.host, port: allowed.port })
      entry.tunnels.set(id, { socket, onData: undefined, onClose: undefined })
      let closed = false
      const finish = () => {
        if (closed) return
        closed = true
        entry.tunnels.delete(id)
        try { entry.channel.send(JSON.stringify({ kind: 'tunnel-close', tunnelId: id })) } catch { /* channel closing */ }
        try { socket.destroy() } catch { /* already closed */ }
      }
      socket.on('data', (buf) => {
        for (let offset = 0; offset < buf.length; offset += TUNNEL_CHUNK_BYTES) {
          try {
            entry.channel.send(JSON.stringify({ kind: 'tunnel-data', tunnelId: id, data: buf.subarray(offset, offset + TUNNEL_CHUNK_BYTES).toString('base64') }))
          } catch { /* channel closing */ }
        }
      })
      socket.on('close', finish)
      socket.on('error', finish)
      return
    }
    const tunnel = entry.tunnels.get(id)
    if (tunnel === undefined) return
    if (message.kind === 'tunnel-data') {
      const buf = Buffer.from(String(message.data ?? ''), 'base64')
      if (tunnel.socket !== null && tunnel.socket !== undefined) tunnel.socket.write(buf)
      else tunnel.onData?.(buf)
      return
    }
    if (message.kind === 'tunnel-close') {
      entry.tunnels.delete(id)
      try { tunnel.socket?.end() } catch { /* already closed */ }
      try { tunnel.onClose?.() } catch { /* listener error */ }
    }
  }

  /** Close one superseded/abandoned connection without touching the current state. */
  #retire(entry) {
    if (entry.closed) return
    entry.closed = true
    if (entry.graceTimer !== null) { clearTimeout(entry.graceTimer); entry.graceTimer = null }
    for (const reject of entry.pending.values()) reject(new Error('P2P connection replaced'))
    entry.pending.clear()
    this.#closeQuietly(entry.pc, entry.channel)
  }

  #closeQuietly(pc, channel) {
    try { channel?.close() } catch { /* already closed */ }
    try { void pc?.close() } catch { /* already closed */ }
  }

  /** Diagnostic detail for status(): why is the transport what it is. */
  detail(peerId) {
    const entry = this.connections.get(peerId)
    return {
      state: this.state(peerId),
      open: this.isOpen(peerId),
      connectionState: entry?.pc?.connectionState ?? null,
      lastState: this.stateTransitions?.get(peerId) ?? null,
      drops: this.drops?.[peerId] ?? 0,
    }
  }

  close(peerId) {
    const entry = this.connections.get(peerId)
    // Always reset the state even if `connections` already lost its entry via
    // channel cleanup — otherwise the state stays stuck at 'p2p' forever.
    if (entry !== undefined) { entry.closed = true; if (entry.graceTimer !== null) { clearTimeout(entry.graceTimer); entry.graceTimer = null } }
    this.connections.delete(peerId)
    try {
      entry?.channel.close()
      void entry?.pc.close()
    } catch {
      /* already closed */
    }
    this.states.set(peerId, 'off')
  }

  /** Close any stale connections for a peer, e.g. after removing it. */
  closeAll() {
    for (const id of [...this.connections.keys()]) this.close(id)
  }
}
