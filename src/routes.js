/**
 * Same-origin control API for the browser half. It is intentionally not a
 * general remote API: only the documented bridge operations are exposed, and
 * every peer call is made by the Host, never by the page.
 */

export const ROUTE_BASE = '/plugins/dsh-device-bridge/api'

const MAX_BODY = 1024 * 1024

function json(res, status, body) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
  })
  res.end(payload)
}

function sameOrigin(req) {
  const origin = req.headers.origin
  if (typeof origin !== 'string' || origin === '') return true
  try {
    return new URL(origin).host === req.headers.host
  } catch {
    return false
  }
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY) {
        reject(new Error('请求体过大'))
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
        reject(new Error(`请求体不是合法 JSON：${error?.message ?? error}`))
      }
    })
    req.on('error', reject)
  })
}

export function registerRoutes(ctx, bridge, logger = console, webProxy = null) {
  ctx.inject(['webServer'], (webCtx) => {
    bridge.webServer = webCtx.webServer
    const route = (handler) =>
      webCtx.effect(
        () =>
          webCtx.webServer.register({
            kind: 'prefix',
            path: ROUTE_BASE,
            auth: 'anonymous',
            handler: async (req, res) => {
              if (!sameOrigin(req)) {
                json(res, 403, { ok: false, error: '跨站请求被拒绝' })
                return
              }
              try {
                const url = new URL(req.url ?? '/', 'http://bridge.local')
                const path = url.pathname.slice(`${ROUTE_BASE}/`.length)
                const result = await handler(req, res, path, url)
                if (result !== undefined) json(res, 200, { ok: true, ...result })
              } catch (error) {
                logger.warn?.(`[device-bridge] api ${req.method} ${req.url}: ${error?.message ?? error}`)
                json(res, 400, {
                  ok: false,
                  code: typeof error?.code === 'string' ? error.code : undefined,
                  activity: Array.isArray(error?.activity) ? error.activity : undefined,
                  error: String(error?.message ?? error),
                })
              }
            },
          }),
        'device-bridge: control api',
      )

    route(async (req, res, path, url) => {
      if (req.method === 'GET' && path === 'status') {
        // Status must stay instant: never await the optional engram health probe here.
        // It refreshes the cached flag in the background; status reads the last known value.
        void bridge.engramAvailable().catch(() => {})
        return bridge.status()
      }

      if (req.method === 'GET' && path === 'calls') {
        return { calls: bridge.recentCallActivity() }
      }

      if (req.method === 'POST' && path === 'settings') {
        const body = await readJson(req)
        const settings = bridge.store.updateSettings(body ?? {})
        if (Object.prototype.hasOwnProperty.call(body ?? {}, 'relayUrl') ||
            Object.prototype.hasOwnProperty.call(body ?? {}, 'relayToken')) {
          bridge.relay.restart()
        }
        if (Object.prototype.hasOwnProperty.call(body ?? {}, 'providerUrl')) {
          void bridge.provider.refresh(true).catch(() => {})
        }
        const { relayToken: _relayToken, ...safeSettings } = settings
        return { settings: { ...safeSettings, relayTokenSet: settings.relayToken !== '' } }
      }

      // ── Service-provider (中转服务商) management ──────────────────────────
      if (req.method === 'GET' && path === 'provider') {
        return { provider: await bridge.provider.refresh(true) }
      }
      if (req.method === 'POST' && path === 'provider/connect') {
        const body = await readJson(req)
        return { provider: await bridge.provider.connect(String(body.token ?? '').trim()) }
      }
      if (req.method === 'POST' && path === 'provider/login-browser') {
        const body = await readJson(req)
        return { provider: await bridge.provider.browserLogin() }
      }
      if (req.method === 'POST' && path === 'provider/select') {
        const body = await readJson(req)
        return { provider: await bridge.provider.setKind(String(body.kind ?? 'auto')) }
      }
      if (req.method === 'POST' && path === 'provider/tailscale/mode') {
        const body = await readJson(req)
        return { provider: await bridge.provider.setTailscaleMode(String(body.mode ?? 'direct')) }
      }
      if (req.method === 'POST' && path === 'provider/tailscale/connect') {
        const body = await readJson(req)
        return { provider: await bridge.provider.tailscaleConnect(String(body.authKey ?? '')) }
      }
      if (req.method === 'POST' && path === 'provider/tailscale/disconnect') {
        return { provider: await bridge.provider.tailscaleDisconnect() }
      }
      if (req.method === 'POST' && path === 'provider/tailscale/funnel') {
        const body = await readJson(req)
        return { provider: await bridge.provider.tailscaleFunnel(body.enable !== false) }
      }
      if (req.method === 'POST' && path === 'provider/route') {
        return { provider: await bridge.provider.routeToBridge() }
      }
      if (req.method === 'POST' && path === 'provider/restore') {
        return { provider: await bridge.provider.restoreRoute() }
      }
      if (req.method === 'POST' && path === 'provider/manual-url') {
        const body = await readJson(req)
        return { provider: await bridge.provider.setManualUrl(String(body.url ?? '')) }
      }
      if (req.method === 'POST' && path === 'provider/disconnect') {
        const body = await readJson(req)
        return { provider: await bridge.provider.disconnect(String(body.provider ?? '')) }
      }
      if (req.method === 'POST' && path === 'provider/purge') {
        const body = await readJson(req)
        return { provider: await bridge.provider.purge(String(body.provider ?? '')) }
      }
      if (req.method === 'GET' && path === 'provider/account') {
        return { provider: await bridge.provider.refresh(true) }
      }

      if (req.method === 'POST' && path === 'device/rename') {
        const body = await readJson(req)
        return { device: bridge.store.renameDevice(body.name) }
      }

      if (req.method === 'GET' && path === 'pair/invite') {
        return { invite: bridge.activeInvite() }
      }

      if (req.method === 'POST' && path === 'pair/invite') {
        return { invite: bridge.createInvite() }
      }

      if (req.method === 'POST' && path === 'pair/cancel') {
        const body = await readJson(req)
        return { cancelled: bridge.cancelInvite(body.pairId) }
      }

      if (req.method === 'POST' && path === 'pair/tailscale-discover') {
        const body = await readJson(req)
        return bridge.discoverTailscalePeers(String(body.code ?? ''), Array.isArray(body.extraAddresses) ? body.extraAddresses : [])
      }
      if (req.method === 'POST' && path === 'pair/join') {
        const body = await readJson(req)
        return bridge.joinInvite(body)
      }

      if (req.method === 'POST' && path === 'peer/remove') {
        const body = await readJson(req)
        const peerId = String(body.peerId ?? '')
        await bridge.unfusePeer(peerId)
        return { removed: bridge.store.removePeer(peerId) }
      }

      if (req.method === 'POST' && path === 'peer/ping') {
        const body = await readJson(req)
        const result = await bridge.call(String(body.peerId ?? ''), 'ping', {}, 8000)
        return { result }
      }
      if (req.method === 'POST' && path === 'peer/p2p') {
        const body = await readJson(req)
        const connected = await bridge.p2p.ensure(String(body.peerId ?? ''))
        return { connected, state: bridge.p2p.state(String(body.peerId ?? '')) }
      }

      if (req.method === 'GET' && path === 'workspaces') {
        const peer = url.searchParams.get('peer') ?? 'all'
        if (peer === 'local') {
          return { peer: 'local', device: bridge.publicIdentity(), ...(await bridge.localWorkspaces()) }
        }
        if (peer === 'all') {
          const local = { peer: 'local', device: bridge.publicIdentity(), ...(await bridge.localWorkspaces()) }
          const peers = []
          for (const item of bridge.store.peers) {
            try {
              const result = await bridge.call(item.id, 'workspaces.list', {}, 15_000)
              peers.push({ peer: item.id, device: { id: item.id, name: item.name, fingerprint: item.fingerprint }, ...result })
            } catch (error) {
              peers.push({ peer: item.id, device: { id: item.id, name: item.name, fingerprint: item.fingerprint }, error: String(error?.message ?? error) })
            }
          }
          return { local, peers }
        }
        // Use longer RPC timeout (25s) + server-side stale-while-revalidate cache so a slow
        // cross-network handshake (7-12s on Windows/Tailscale) never flashes an empty/error list.
        bridge.remoteWsCache ??= new Map()
        const item = bridge.store.peer(peer)
        const deviceInfo = item === undefined ? null : { id: item.id, name: item.name, fingerprint: item.fingerprint }
        const cached = bridge.remoteWsCache.get(peer)
        const now = Date.now()
        // Fresh cache (< 12s): return immediately with no network wait.
        if (cached !== undefined && now - cached.at < 12_000) {
          return { peer, device: deviceInfo, ...cached.data, cached: true }
        }
        // De-duplicate concurrent fetches for the same peer.
        bridge.remoteWsInflight ??= new Map()
        if (!bridge.remoteWsInflight.has(peer)) {
          const p = bridge.call(peer, 'workspaces.list', {}, 26_000)
            .then((data) => {
              bridge.remoteWsCache.set(peer, { at: Date.now(), data })
              return data
            })
            .finally(() => { bridge.remoteWsInflight.delete(peer) })
          bridge.remoteWsInflight.set(peer, p)
        }
        try {
          // If we have stale cache and the live fetch is taking > 4s, return cached immediately!
          const inflight = bridge.remoteWsInflight.get(peer)
          const timeoutGuard = new Promise((resolve) => setTimeout(() => resolve('__STALE_TIMEOUT__'), cached ? 3500 : 22_000))
          const result = await Promise.race([inflight, timeoutGuard])
          if (result !== '__STALE_TIMEOUT__') return { peer, device: deviceInfo, ...result }
          return { peer, device: deviceInfo, ...cached.data, stale: true }
        } catch (error) {
          if (cached !== undefined) return { peer, device: deviceInfo, ...cached.data, stale: true }
          throw error
        }
      }

      if (req.method === 'GET' && path === 'session') {
        const peer = url.searchParams.get('peer') ?? ''
        const id = url.searchParams.get('id') ?? ''
        if (peer === 'local') {
          const events = await bridge.sessionEvents(id, Number(url.searchParams.get('max') ?? '80'))
          return { peer: 'local', ...events }
        }
        return { peer, ...(await bridge.call(peer, 'sessions.events', { sessionId: id, maxMessages: Number(url.searchParams.get('max') ?? 120) }, 30_000)) }
      }

      if (req.method === 'POST' && path === 'session/prompt') {
        const body = await readJson(req)
        const peer = String(body.peer ?? 'local')
        if (peer === 'local') {
          return bridge.sessionPrompt(String(body.sessionId ?? ''), String(body.text ?? ''), body.mode, body.modelSelection)
        }
        return bridge.call(peer, 'sessions.prompt', {
          sessionId: body.sessionId,
          text: body.text,
          mode: body.mode,
          modelSelection: body.modelSelection,
        }, 30_000)
      }

      if (req.method === 'POST' && path === 'session/model') {
        const body = await readJson(req)
        const peer = String(body.peer ?? 'local')
        if (peer === 'local') {
          return bridge.sessionModels(String(body.sessionId ?? ''), body.provider, body.model, body.reasoningEffort)
        }
        return bridge.call(peer, 'sessions.model', {
          sessionId: body.sessionId,
          provider: body.provider,
          model: body.model,
          reasoningEffort: body.reasoningEffort,
        }, 30_000)
      }

      if (req.method === 'POST' && path === 'session/permission') {
        const body = await readJson(req)
        const peer = String(body.peer ?? 'local')
        if (peer === 'local') {
          return bridge.sessionPermission(String(body.sessionId ?? ''), body.preset)
        }
        return bridge.call(peer, 'sessions.permission', { sessionId: body.sessionId, preset: body.preset }, 30_000)
      }

      if (req.method === 'POST' && path === 'session/stop') {
        const body = await readJson(req)
        const peer = String(body.peer ?? 'local')
        if (peer === 'local') {
          return bridge.sessionStop(String(body.sessionId ?? ''))
        }
        return bridge.call(peer, 'sessions.stop', { sessionId: body.sessionId }, 20_000)
      }

      if (req.method === 'POST' && path === 'session/create') {
        const body = await readJson(req)
        const peer = String(body.peer ?? 'local')
        if (peer === 'local') {
          return bridge.sessionCreate({ workspaceId: body.workspaceId, cwd: body.cwd, text: body.text, modelSelection: body.modelSelection, permission: body.permission })
        }
        return bridge.call(peer, 'sessions.create', {
          workspaceId: body.workspaceId,
          cwd: body.cwd,
          text: body.text,
          modelSelection: body.modelSelection,
          permission: body.permission,
        }, 60_000)
      }

      // Session/workspace row actions. Local calls go straight to Host
      // services; remote calls use the encrypted peer RPC channel so the same
      // menu works on another computer.
      if (req.method === 'POST' && path.startsWith('action/')) {
        const body = await readJson(req)
        const peer = String(body.peer ?? 'local')
        const kind = path.slice('action/'.length)
        if (peer === 'local') {
          switch (kind) {
            case 'session-rename':
              return bridge.sessionRename(String(body.sessionId ?? ''), String(body.title ?? ''))
            case 'session-fork':
              return bridge.sessionFork(String(body.sessionId ?? ''))
            case 'session-archive':
              return bridge.sessionArchive(String(body.sessionId ?? ''), body.stopActivity === true)
            case 'session-unarchive':
              return bridge.sessionUnarchive(String(body.sessionId ?? ''))
            case 'session-pin':
              return bridge.sessionPin(String(body.sessionId ?? ''), body.pinned === true)
            case 'session-read':
              return bridge.sessionMarkRead(String(body.sessionId ?? ''), body.unread === true)
            case 'workspace-rename':
              return bridge.workspaceRename(String(body.workspaceId ?? ''), String(body.title ?? ''))
            case 'workspace-delete':
              return bridge.workspaceDelete(String(body.workspaceId ?? ''))
            case 'workspace-archive-all':
              return bridge.workspaceArchiveAll(String(body.workspaceId ?? ''))
            default:
              json(res, 404, { ok: false, error: `unknown action: ${kind}` })
              return undefined
          }
        }
        const rpcMap = {
          'session-rename': ['sessions.rename', { sessionId: body.sessionId, title: body.title }, 30_000],
          'session-fork': ['sessions.fork', { sessionId: body.sessionId }, 60_000],
          'session-archive': ['sessions.archive', { sessionId: body.sessionId, stopActivity: body.stopActivity === true }, 30_000],
          'session-unarchive': ['sessions.unarchive', { sessionId: body.sessionId }, 30_000],
          'session-pin': ['sessions.pin', { sessionId: body.sessionId, pinned: body.pinned === true }, 30_000],
          'session-read': ['sessions.read', { sessionId: body.sessionId, unread: body.unread === true }, 20_000],
          'workspace-rename': ['workspaces.rename', { workspaceId: body.workspaceId, title: body.title }, 30_000],
          'workspace-delete': ['workspaces.delete', { workspaceId: body.workspaceId }, 30_000],
          'workspace-archive-all': ['workspaces.archiveAll', { workspaceId: body.workspaceId }, 60_000],
        }
        const target = rpcMap[kind]
        if (target === undefined) {
          json(res, 404, { ok: false, error: `unknown action: ${kind}` })
          return undefined
        }
        return bridge.call(peer, target[0], target[1], target[2])
      }

      // ── Native page: the peer's real DSH Web UI, served by the local proxy ──
      // Self-check for the native-page prerequisites (never returns the token itself).
      if (req.method === 'GET' && path === 'web/native-info') {
        const info = bridge.webNative()
        return {
          ok: info.ok === true, origin: info.origin, port: info.port, protocol: info.protocol,
          tokenAvailable: info.tokenAvailable === true,
          token: info.token,
          proxyPort: webProxy?.proxyPort ?? 0,
          proxyUrl: webProxy?.publicOrigin ?? '',
        }
      }
      if (req.method === 'POST' && path === 'web/native') {
        const body = await readJson(req)
        const peer = String(body.peer ?? '')
        const sessionId = String(body.sessionId ?? '')
        if (peer === '' || peer === 'local') throw new Error('原生页面只用于远端设备')
        if (webProxy === null) throw new Error('原生页面代理不可用')
        await webProxy.start()
        if (webProxy.proxyPort === 0) throw new Error('原生页面代理未启动')
        const info = await bridge.call(peer, 'web.native', {}, 20_000)
        if (info === null || info === undefined || info.ok === false) {
          throw new Error(String(info?.error ?? '远端没有可用的 DSH Web 服务'))
        }
        const selected = webProxy.select(peer, sessionId, info)
        return {
          url: selected.url,
          tokenAvailable: selected.tokenAvailable,
          origin: info.origin,
          port: info.port,
          protocol: info.protocol,
        }
      }

      if (req.method === 'GET' && path === 'workspace-catalog') {
        return bridge.workspaceCatalog()
      }
      if (req.method === 'POST' && path === 'workspace/query') {
        const body = await readJson(req)
        return bridge.workspaceQuery(body ?? {})
      }

      if (req.method === 'POST' && path === 'session/handoff') {
        const body = await readJson(req)
        return bridge.handoff(String(body.peer ?? ''), String(body.sessionId ?? ''), body.workspaceId, String(body.instruction ?? ''))
      }

      if (req.method === 'GET' && path === 'files') {
        const peer = url.searchParams.get('peer') ?? ''
        const root = url.searchParams.get('root') ?? ''
        const relative = url.searchParams.get('path') ?? ''
        if (peer === 'local') return { peer: 'local', ...(await bridge.filesList(root, relative)) }
        return { peer, ...(await bridge.call(peer, 'files.list', { root, path: relative }, 20_000)) }
      }

      if (req.method === 'GET' && path === 'file') {
        const peer = url.searchParams.get('peer') ?? ''
        const root = url.searchParams.get('root') ?? ''
        const relative = url.searchParams.get('path') ?? ''
        if (peer === 'local') return { peer: 'local', ...(await bridge.filesRead(root, relative, 256 * 1024)) }
        return { peer, ...(await bridge.call(peer, 'files.read', { root, path: relative, maxBytes: 256 * 1024 }, 30_000)) }
      }

      if (req.method === 'POST' && path === 'files/pull') {
        const body = await readJson(req)
        return bridge.pullWorkspace(String(body.peer ?? ''), String(body.workspaceId ?? ''))
      }

      if (req.method === 'POST' && path === 'memory/sync') {
        const body = await readJson(req)
        const peer = String(body.peer ?? '')
        const direction = body.direction === 'push' ? 'push' : 'pull'
        const scopes = Array.isArray(body.scopes) ? body.scopes : bridge.store.settings.memoryScopes
        return direction === 'push' ? bridge.pushMemory(peer, scopes) : bridge.pullMemory(peer, scopes)
      }

      if (req.method === 'GET' && path === 'health') {
        return { device: bridge.publicIdentity(), relay: bridge.relay.url !== '' }
      }

      json(res, 404, { ok: false, error: `unknown bridge route: ${path}` })
      return undefined
    })
  })
}
