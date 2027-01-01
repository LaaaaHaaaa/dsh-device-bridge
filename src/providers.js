/**
 * Transport provider manager for dsh-device-bridge.
 *
 * Selectable providers (`settings.providerKind`):
 *   - `auto`      : P2P first; signaling & fallback use connected Tailscale
 *                   addresses (mesh IP / Funnel) plus an optional manual URL.
 *   - `tailscale` : Tailscale WireGuard overlay (`100.x.x.x` direct) and/or Funnel.
 *   - `relay`     : Self-hosted / operator relay URL only.
 *
 * Optional manual provider URL (`settings.providerUrl`): any http(s) URL that
 * reaches this bridge's peer API (for users of their own tunnels / reverse
 * proxies, e.g. Cloudflare Tunnel or frp).
 */

import { TailscaleAdapter, TAILSCALE_DOWNLOAD_URL, TAILSCALE_ADMIN_URL, TAILSCALE_ACL_URL } from './tailscale.js'

const REFRESH_TTL_MS = 8_000
const VALID_KINDS = new Set(['auto', 'tailscale', 'relay'])

function normalizeUrl(value) {
  return String(value ?? '').trim().replace(/\/+$/, '')
}

export class ProviderManager {
  constructor({ ctx, bridge, store, logger = console }) {
    this.ctx = ctx
    this.bridge = bridge
    this.store = store
    this.logger = logger
    this.ts = new TailscaleAdapter({ store, logger })
    this.cache = null
  }

  get peerPort() {
    return (this.bridge.port ?? (Number(this.store.settings.listenPort) || 51888))
  }

  get kind() {
    const k = String(this.store.settings.providerKind ?? 'auto')
    return VALID_KINDS.has(k) ? k : 'auto'
  }

  async refresh(force = false) {
    const now = Date.now()
    if (!force && this.cache !== null && now - this.cache.at < REFRESH_TTL_MS) return this.#publish(this.cache.data)
    const kind = this.kind

    const tsBase = await this.ts.readStatus().catch((error) => ({
      available: false, installed: false, connected: false, error: String(error?.message ?? error),
    }))

    const manualUrl = normalizeUrl(this.store.settings.providerUrl)
    const tsMode = this.store.settings.tailscaleMode === 'funnel' ? 'funnel' : 'direct'

    const tsIpv4Url = (tsBase.connected === true && tsBase.ipv4) ? `http://${tsBase.ipv4}:${this.peerPort}` : ''
    const tsFunnelUrl = tsBase.funnelActive && tsBase.funnelPublicUrl ? normalizeUrl(tsBase.funnelPublicUrl) : ''
    const tsMeshUsable = tsIpv4Url !== '' ? [tsIpv4Url] : []
    const tsFunnelUsable = tsFunnelUrl !== '' ? [tsFunnelUrl] : []
    const funnelPointsToBridge = (() => {
      const m = String(tsBase.funnelTarget ?? '').match(/:(\d+)$/)
      return m ? Number(m[1]) === this.peerPort : false
    })()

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
      funnelPointsToBridge,
      urls: [...new Set(tsMode === 'funnel' ? tsFunnelUsable : tsMeshUsable)],
      usableUrls: [...new Set([...tsMeshUsable, ...tsFunnelUsable])],
      downloadUrl: TAILSCALE_DOWNLOAD_URL,
      adminUrl: TAILSCALE_ADMIN_URL,
      aclUrl: TAILSCALE_ACL_URL,
    }

    let activeUrls = []
    let transportOrder = ['p2p', 'provider', 'lan', 'relay']
    if (kind === 'tailscale') {
      activeUrls = [...tailscaleInfo.urls]
    } else if (kind === 'relay') {
      activeUrls = []
      transportOrder = ['p2p', 'lan', 'relay']
    } else {
      // auto: Tailscale mesh/Funnel URLs when connected and active for this bridge.
      activeUrls = [...tailscaleInfo.usableUrls]
    }
    if (manualUrl !== '' && kind !== 'relay') {
      activeUrls = [...new Set([...activeUrls, manualUrl])]
    }

    // Shareable addresses included in invites and peer address advertisements:
    // Tailscale mesh / Funnel URLs reachable on this bridge.
    const shareableAddresses = [...(tailscaleInfo.connected ? tailscaleInfo.usableUrls : [])]

    const p2pActive = this.bridge.p2p ? this.store.peers.filter((peer) => this.bridge.p2p.state(peer.id) === 'p2p').length : 0
    const selectedName = kind === 'auto' ? '自动（P2P 优先）' : kind === 'tailscale' ? 'Tailscale' : '自建中转'
    const effectiveLabel = kind === 'auto'
      ? (activeUrls.length > 0 ? 'Tailscale' : '')
      : (kind === 'tailscale' && tailscaleInfo.connected ? 'Tailscale' : '')

    const data = {
      checkedAt: now,
      kind,
      providerKind: kind,
      providerName: selectedName,
      effectiveProviderLabel: effectiveLabel,
      connected: kind === 'tailscale' ? tailscaleInfo.connected : false,
      activeUrls,
      shareableAddresses,
      gateway: { peerPort: this.peerPort, manualUrl },
      p2p: { available: this.bridge.p2p?.available !== false, active: p2pActive },
      transportOrder,
      providers: { tailscale: tailscaleInfo },
    }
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
    const raw = String(kind ?? 'auto')
    // Graceful migration from older profiles that had 'zeronews' selected.
    const k = raw === 'zeronews' ? 'auto' : raw
    if (!VALID_KINDS.has(k)) throw new Error(`未知服务商类型：${raw}`)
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

  async tailscaleConnect(authKey = '') {
    await this.ts.connect(authKey)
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

  async browserLogin() {
    await this.ts.connect('')
    this.#invalidate()
    return this.refresh(true)
  }

  async disconnect(provider = '') {
    if (provider === 'tailscale' || provider === '' || this.kind === 'tailscale') await this.ts.disconnect()
    this.#invalidate()
    return this.refresh(true)
  }

  async purge(provider = '') {
    if (provider === 'tailscale' || provider === '') await this.ts.disconnect()
    this.#invalidate()
    return this.refresh(true)
  }

  async setManualUrl(url) {
    const clean = normalizeUrl(url)
    if (clean !== '' && !/^https?:\/\//i.test(clean)) throw new Error('通道地址需为 http(s) 地址')
    this.store.updateSettings({ providerUrl: clean })
    this.#invalidate()
    return this.refresh(true)
  }

  // Legacy stub endpoints removed from UI — respond safely without error if old tabs call them.
  async routeToBridge() { return this.refresh(true) }
  async restoreRoute() { return this.refresh(true) }
  async connect() { return this.tailscaleConnect('') }
}
