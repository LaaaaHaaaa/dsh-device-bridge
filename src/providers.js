/**
 * Multi-provider transport manager for dsh-device-bridge.
 *
 * Selectable providers (`settings.providerKind`):
 *   - `auto`      : P2P first, auto-preferred provider (Tailscale direct mesh IP
 *                   if connected, else ZeroNews tunnel if routed to bridge),
 *                   plus optional manual URL. Best default.
 *   - `zeronews`  : ZeroNews reverse-HTTPS tunnel (standalone, no mobile plugin).
 *   - `tailscale` : Tailscale WireGuard overlay (`100.x.x.x` direct) and/or Funnel.
 *   - `relay`     : Self-hosted / operator relay URL only (P2P is still tried first
 *                   whenever a route exists; setting P2P off is explicit).
 *
 * ZeroNews tunnel route backups are kept per-tunnel in provider-route.json so
 * switching providers never clobbers another provider's routing state.
 */

import fs from 'node:fs'
import path from 'node:path'
import { StandaloneZeroNews, ZERO_NEWS_SUBSCRIBE_URL, ZERO_NEWS_CONSOLE_URL } from './zeronews-standalone.js'
import { TailscaleAdapter, TAILSCALE_DOWNLOAD_URL, TAILSCALE_ADMIN_URL, TAILSCALE_ACL_URL } from './tailscale.js'

const REFRESH_TTL_MS = 8_000
const VALID_KINDS = new Set(['auto', 'zeronews', 'tailscale', 'relay'])

function normalizeUrl(value) {
  return String(value ?? '').trim().replace(/\/+$/, '')
}

function splitHostPort(local) {
  const text = String(local ?? '').trim()
  const cut = text.lastIndexOf(':')
  if (cut <= 0) return { host: text, port: 0 }
  return { host: text.slice(0, cut), port: Number(text.slice(cut + 1)) || 0 }
}

export class ProviderManager {
  constructor({ ctx, bridge, store, logger = console }) {
    this.ctx = ctx
    this.bridge = bridge
    this.store = store
    this.logger = logger
    this.zn = new StandaloneZeroNews({ store, logger })
    this.ts = new TailscaleAdapter({ store, logger })
    this.cache = null
    this.routeFile = path.join(path.dirname(store.file), 'provider-route.json')
  }

  get peerPort() {
    return (this.bridge.port ?? (Number(this.store.settings.listenPort) || 51888))
  }

  get kind() {
    const k = String(this.store.settings.providerKind ?? 'auto')
    return VALID_KINDS.has(k) ? k : 'auto'
  }

  #readRouteBackupMap() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.routeFile, 'utf8'))
      if (raw && raw.tunnelId) return { [raw.tunnelId]: raw } // migrate legacy single-object format
      return raw && typeof raw === 'object' ? raw : {}
    } catch { return {} }
  }

  #writeRouteBackupMap(map) {
    try {
      if (map === null || Object.keys(map).length === 0) fs.rmSync(this.routeFile, { force: true })
      else fs.writeFileSync(this.routeFile, JSON.stringify(map, null, 2), { mode: 0o600 })
    } catch (error) {
      this.logger.warn?.(`[device-bridge] provider route backup failed: ${error?.message ?? error}`)
    }
  }

  async refresh(force = false) {
    const now = Date.now()
    if (!force && this.cache !== null && now - this.cache.at < REFRESH_TTL_MS) return this.#publish(this.cache.data)
    const kind = this.kind

    // Gather lightweight statuses for both providers (cached inside adapter via TTL at caller).
    const [znBase, tsBase] = await Promise.all([
      this.zn.readAccount().catch((error) => ({ ok: false, available: false, error: String(error?.message ?? error), login: false, connected: false, tunnels: [] })),
      this.ts.readStatus().catch((error) => ({ available: false, installed: false, connected: false, error: String(error?.message ?? error) })),
    ])

    // ── ZeroNews summary & route info ───────────────────────────────────────
    const activeTunnels = (znBase.tunnels ?? []).filter((t) => t.enabled !== false && String(t.status).toLowerCase() === 'active')
    const primaryTunnel = activeTunnels[0] ?? null
    const znPublicUrls = activeTunnels.map((t) => (t.domain ? `https://${t.domain}` : '')).filter(Boolean)
    const target = primaryTunnel?.local ?? ''
    const targetPort = splitHostPort(target).port
    const znPointsToBridge = target !== '' && targetPort === this.peerPort
    const backups = this.#readRouteBackupMap()
    const znBackup = primaryTunnel ? backups[primaryTunnel.id] : null
    const znCanRestore = Boolean(znBackup && znBackup.previousLocal && znBackup.previousLocal !== target)
    const manualUrl = normalizeUrl(this.store.settings.providerUrl)
    const tsMode = this.store.settings.tailscaleMode === 'funnel' ? 'funnel' : 'direct'

    const zeronewsInfo = {
      ...znBase,
      providerKind: 'zeronews',
      providerName: 'ZeroNews',
      standalone: true,
      tunnel: primaryTunnel,
      publicUrls: znPublicUrls,
      gateway: {
        peerPort: this.peerPort,
        mode: znPointsToBridge ? 'bridge' : (target !== '' ? 'other' : (znBase.connected ? 'free' : 'none')),
        target,
        pointsToBridge: znPointsToBridge,
        previousTarget: znCanRestore ? znBackup.previousLocal : '',
        canRouteToBridge: znBase.connected === true && !znPointsToBridge,
        canRestore: znCanRestore,
        manualUrl,
      },
      usableUrls: znPointsToBridge ? znPublicUrls : [],
      subscribeUrl: ZERO_NEWS_SUBSCRIBE_URL,
      consoleUrl: ZERO_NEWS_CONSOLE_URL,
    }

    // ── Tailscale summary & routes ──────────────────────────────────────────
    const tsIpv4Url = (tsBase.connected === true && tsBase.ipv4) ? `http://${tsBase.ipv4}:${this.peerPort}` : ''
    const tsFunnelUrl = tsBase.funnelActive && tsBase.funnelPublicUrl ? normalizeUrl(tsBase.funnelPublicUrl) : ''
    const tsMeshUsable = tsBase.connected === true && tsIpv4Url !== '' ? [tsIpv4Url] : []
    const tsFunnelUsable = tsFunnelUrl !== '' ? [tsFunnelUrl] : []
    const tailscaleInfo = {
      ...tsBase,
      providerKind: 'tailscale',
      providerName: 'Tailscale',
      standalone: true,
      mode: tsMode,
      ipv4Url: tsIpv4Url,
      funnelUrl: tsFunnelUrl,
      funnelTargetPort: (() => {
        const m = String(tsBase.funnelTarget ?? '').match(/:(\d+)$/)
        return m ? Number(m[1]) : 0
      })(),
      funnelPointsToBridge: (() => {
        const m = String(tsBase.funnelTarget ?? '').match(/:(\d+)$/)
        return m ? Number(m[1]) === this.peerPort : false
      })(),
      urls: [...new Set([...(tsMode === 'funnel' ? tsFunnelUsable : tsMeshUsable), ...(tsMode === 'direct' && tsFunnelUsable.length ? [] : [])])],
      usableUrls: [...new Set([...tsMeshUsable, ...tsFunnelUsable])],
      downloadUrl: TAILSCALE_DOWNLOAD_URL,
      adminUrl: TAILSCALE_ADMIN_URL,
      aclUrl: TAILSCALE_ACL_URL,
    }

    // ── Combine provider URLs according to selected kind ────────────────────
    let activeUrls = []
    let effectiveProviderName = ''
    let transportOrder = ['p2p', 'provider', 'lan', 'relay']
    if (kind === 'zeronews') {
      activeUrls = [...zeronewsInfo.usableUrls]
      effectiveProviderName = zeronewsInfo.connected ? 'ZeroNews' : ''
    } else if (kind === 'tailscale') {
      activeUrls = [...tailscaleInfo.urls]
      effectiveProviderName = tailscaleInfo.connected ? 'Tailscale' : ''
    } else if (kind === 'relay') {
      activeUrls = []
      effectiveProviderName = '自建中转'
      // With relay chosen, still use P2P when an existing route lets us exchange signaling;
      // prefer LAN direct before relay so local LAN stays fast, relay is the bridge between remote LANs.
      transportOrder = ['p2p', 'lan', 'relay']
    } else {
      // auto: use whichever provider is connected & routed.
      activeUrls = [...tailscaleInfo.usableUrls, ...zeronewsInfo.usableUrls]
      const names = []
      if (tailscaleInfo.usableUrls.length > 0) names.push('Tailscale')
      if (zeronewsInfo.usableUrls.length > 0) names.push('ZeroNews')
      effectiveProviderName = names.join(' + ')
    }
    if (manualUrl !== '' && kind !== 'relay') {
      activeUrls = [...activeUrls, manualUrl]
    }

    // Build merged peer address list (used by bridge.allAddresses()).
    // Only Tailscale mesh IPs and URLs actively pointing to this bridge are shared.
    const shareableAddresses = [...new Set([
      ...(tailscaleInfo.connected ? (tailscaleInfo.usableUrls ?? []) : []),
      ...zeronewsInfo.usableUrls,
    ])]

    const p2pActive = this.bridge.p2p ? this.store.peers.filter((peer) => this.bridge.p2p.state(peer.id) === 'p2p').length : 0
    const selectedName = kind === 'auto' ? '自动（P2P 优先）' : kind === 'zeronews' ? 'ZeroNews' : kind === 'tailscale' ? 'Tailscale' : '自建中转'
    const data = {
      checkedAt: now,
      kind,
      providerName: selectedName,
      effectiveProviderLabel: effectiveProviderName,
      providerKind: kind === 'auto' ? 'auto' : kind,
      connected: kind === 'zeronews' ? zeronewsInfo.connected : kind === 'tailscale' ? tailscaleInfo.connected : false,
      activeUrls,
      shareableAddresses,
      gateway: {
        peerPort: this.peerPort,
        manualUrl,
      },
      p2p: { available: this.bridge.p2p?.available !== false, active: p2pActive },
      transportOrder,
      providers: {
        zeronews: zeronewsInfo,
        tailscale: tailscaleInfo,
      },
    }
    // Top-level compat fields for existing ZeroNews consumers.
    data.account = zeronewsInfo.account
    data.tunnel = zeronewsInfo.tunnel
    data.traffic = zeronewsInfo.traffic
    data.publicUrls = zeronewsInfo.publicUrls
    data.login = zeronewsInfo.login
    data.loginPending = zeronewsInfo.loginPending
    data.loginUrl = zeronewsInfo.loginUrl
    this.cache = { at: now, data }
    return this.#publish(data)
  }

  #publish(data) {
    try {
      this.bridge.setProviderUrls(data.activeUrls ?? [])
      this.bridge.providerShareableAddresses = data.shareableAddresses ?? []
    } catch { /* ignore */ }
    return data
  }

  snapshot() {
    return this.cache?.data ?? null
  }

  #invalidate() { this.cache = null }

  async setKind(kind) {
    const k = String(kind ?? 'auto')
    if (!VALID_KINDS.has(k)) throw new Error(`未知服务商类型：${k}`)
    this.store.updateSettings({ providerKind: k })
    this.#invalidate()
    return this.refresh(true)
  }

  async setTailscaleMode(mode) {
    const m = mode === 'funnel' ? 'funnel' : 'direct'
    this.store.updateSettings({ tailscaleMode: m })
    this.#invalidate()
    return this.refresh(true)
  }

  // ── ZeroNews actions (always operate on ZeroNews specifically) ────────────
  async routeToBridge() {
    const st = await this.zn.readAccount()
    if (!st.connected) throw new Error('ZeroNews 尚未连接：请先粘贴 AuthToken 连接，或点击「浏览器登录」完成授权')
    const active = (st.tunnels ?? []).find((t) => t.enabled !== false && String(t.status).toLowerCase() === 'active') ?? null
    const backups = this.#readRouteBackupMap()
    if (active === null) {
      await this.zn.ensureTunnelPointingTo(this.peerPort)
      this.#invalidate()
      await this.#ensureKindAfterRoute('zeronews')
      return this.refresh(true)
    }
    const { port: targetPort } = splitHostPort(active.local)
    if (targetPort !== this.peerPort) {
      if (!backups[active.id] || !backups[active.id].previousLocal) backups[active.id] = { tunnelId: active.id, previousLocal: active.local }
      this.#writeRouteBackupMap(backups)
      await this.zn.setTunnelLocal(active.id, '127.0.0.1', this.peerPort)
    }
    this.#invalidate()
    await new Promise((resolve) => setTimeout(resolve, 1200))
    await this.#ensureKindAfterRoute('zeronews')
    return this.refresh(true)
  }

  async #ensureKindAfterRoute(kind) {
    if (this.kind === 'auto' || this.kind === kind) return
    this.store.updateSettings({ providerKind: kind })
  }

  async restoreRoute() {
    const backups = this.#readRouteBackupMap()
    const ids = Object.keys(backups)
    if (ids.length === 0 || !backups[ids[0]]) throw new Error('没有可恢复的 ZeroNews 原隧道指向')
    // Restore the first backup entry (there is at most 1 tunnel on free plans).
    const backup = backups[ids[0]]
    const { host, port } = splitHostPort(backup.previousLocal)
    if (port <= 0) throw new Error('原隧道目标无效')
    await this.zn.setTunnelLocal(backup.tunnelId, host || '127.0.0.1', port)
    delete backups[ids[0]]
    this.#writeRouteBackupMap(backups)
    this.#invalidate()
    await new Promise((resolve) => setTimeout(resolve, 1200))
    return this.refresh(true)
  }

  async connect(token = '', provider = '') {
    const target = provider || (this.kind === 'tailscale' ? 'tailscale' : 'zeronews')
    if (target === 'tailscale') {
      await this.ts.connect(token)
    } else {
      await this.zn.connect(token)
      // Auto-switch kind so the newly connected provider becomes active.
      if (this.kind === 'tailscale') this.store.updateSettings({ providerKind: 'zeronews' })
    }
    this.#invalidate()
    return this.refresh(true)
  }

  async tailscaleConnect(authKey = '') {
    await this.ts.connect(authKey)
    if (this.kind !== 'auto' && this.kind !== 'tailscale') this.store.updateSettings({ providerKind: 'tailscale' })
    this.#invalidate()
    return this.refresh(true)
  }

  async tailscaleDisconnect() {
    await this.ts.disconnect()
    this.#invalidate()
    return this.refresh(true)
  }

  async tailscaleFunnel(enable) {
    if (enable) {
      await this.ts.enableFunnel(this.peerPort)
      this.store.updateSettings({ tailscaleMode: 'funnel' })
    } else {
      await this.ts.disableFunnel()
      this.store.updateSettings({ tailscaleMode: 'direct' })
    }
    this.#invalidate()
    return this.refresh(true)
  }

  async browserLogin(provider = 'zeronews') {
    if (provider === 'tailscale') {
      return this.tailscaleConnect('')
    }
    const result = await this.zn.startBrowserLogin()
    this.#invalidate()
    return { ...(await this.refresh(true)), loginUrl: result?.url ?? result?.loginUrl ?? this.zn.loginUrl, loginMessage: result?.message ?? result?.error ?? '' }
  }

  async disconnect(provider = '') {
    const target = provider || this.kind
    if (target === 'tailscale') await this.ts.disconnect()
    else await this.zn.disconnect()
    this.#invalidate()
    return this.refresh(true)
  }

  async purge(provider = '') {
    const target = provider || (this.kind === 'tailscale' ? 'tailscale' : 'zeronews')
    if (target === 'tailscale') {
      await this.ts.disconnect()
    } else {
      await this.zn.purge()
      this.#writeRouteBackupMap(null)
    }
    this.#invalidate()
    return this.refresh(true)
  }

  async setManualUrl(url) {
    const clean = normalizeUrl(url)
    if (clean !== '' && !/^https?:\/\//i.test(clean)) throw new Error('服务商通道地址需为 http(s) 地址')
    this.store.updateSettings({ providerUrl: clean })
    this.#invalidate()
    return this.refresh(true)
  }
}
