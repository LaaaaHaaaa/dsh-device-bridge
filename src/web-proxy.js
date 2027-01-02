/**
 * Native-page proxy: serves the paired peer's OWN DSH Web app (its real,
 * unmodified browser UI) on a separate loopback origin, tunneling HTTP and
 * WebSocket bytes through the bridge's existing encrypted P2P channel.
 *
 * The page is the remote DSH's full Web shell — every native plugin, the
 * native conversation view, model/permission menus, session panel, etc.
 *
 * Cookie isolation (same-site iframe)
 *   The iframe must share the top page's site or the DSH auth cookie —
 *   `SameSite=Strict` — is never sent in the third-party iframe context
 *   (the page then stays blank: 401 after its `/` load). Top DSH pages live
 *   at `http://127.0.0.1:3080`, so the proxy is `http://127.0.0.1:<proxyPort>`
 *   (same scheme + host → same-site; only the port differs).
 *   Cookie names are namespaced in both directions instead: upstream
 *   Set-Cookie names get the `dsb~` prefix, and only `dsb~`-prefixed browser
 *   cookies are forwarded upstream with the prefix removed. This keeps the
 *   remote DSH login cookie from colliding with (or replacing) this computer's
 *   own DSH auth cookie, which shares the same host and the same
 *   authority-hash cookie name (`sha256('127.0.0.1:3080')`).
 *   Upstream requests are made as if they came from the peer's own loopback
 *   web origin: Host / Origin / Referer are rewritten to the remote origin
 *   that `web.native` reported.
 *
 * Two listeners:
 *   • proxy  (http://127.0.0.1:<proxyPort>) → the browser-facing origin;
 *   • tunnel (127.0.0.1:<tunnelPort>) → every accepted TCP connection is
 *     relayed byte-for-byte to the peer's 127.0.0.1:<remote web port> through
 *     P2PManager.openTunnel(); Node's http client then speaks HTTP over it.
 *
 * Deep link
 *   A `__dsb_session` query marks the session that should open in the iframe.
 *   It is stripped before forwarding, carried through DSH's login redirect,
 *   and injected into index.html as a localStorage pre-seed for
 *   `dsh.sessions.current` ({sessionId}) before the app boots. After that the
 *   app's own navigation/persistence takes over.
 */
import http from 'node:http'
import net from 'node:net'

const BIND_HOST = '127.0.0.1'
const DEFAULT_PROXY_PORT = 31881
const DEFAULT_TUNNEL_PORT = 31882
const PORT_SEARCH_SPAN = 24
const SESSION_MARKER = '__dsb_session'
const SESSION_ID_RE = /^[A-Za-z0-9_.:-]{1,200}$/ // ids and subagent addresses

/** Hop-by-hop response headers that must not be copied onto the client response. */
const HOP_BY_HOP = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailer', 'transfer-encoding', 'upgrade',
])

/** Namespace for the remote DSH's cookies inside this browser's 127.0.0.1 jar. */
const REMOTE_COOKIE_PREFIX = 'dsb~'

/** `name=value; attrs` → `dsb~name=value; attrs` (the cookie's attributes are untouched). */
function namespaceSetCookie(value) {
  const text = String(value)
  const at = text.indexOf('=')
  if (at <= 0 || text.startsWith(REMOTE_COOKIE_PREFIX)) return text
  return REMOTE_COOKIE_PREFIX + text
}

/**
 * Forward only our namespaced remote cookies, restoring their original names.
 * The browser also sends this computer's own DSH cookie to the proxy (same
 * host); it must never reach the peer's DSH, whose authority hash would make
 * it a conflicting same-name credential.
 */
function upstreamCookieHeader(header) {
  if (typeof header !== 'string' || header === '') return ''
  const out = []
  for (const pair of header.split(';')) {
    const trimmed = pair.trim()
    if (!trimmed.startsWith(REMOTE_COOKIE_PREFIX)) continue
    out.push(trimmed.slice(REMOTE_COOKIE_PREFIX.length))
  }
  return out.join('; ')
}

function pickPort(server, startPort) {
  return new Promise((resolve, reject) => {
    let port = startPort
    const attempt = () => {
      server.once('error', onError)
      server.once('listening', onListening)
      server.listen(port, BIND_HOST)
    }
    const onError = (error) => {
      server.removeListener('listening', onListening)
      if (error?.code === 'EADDRINUSE' && port < startPort + PORT_SEARCH_SPAN) {
        port += 1
        attempt()
        return
      }
      reject(error)
    }
    const onListening = () => {
      server.removeListener('error', onError)
      resolve(server.address().port)
    }
    attempt()
  })
}

function headerString(value) {
  if (Array.isArray(value)) return value.join(', ')
  return typeof value === 'string' ? value : ''
}

/**
 * Pre-seed the native app's persisted current-session selection. The store
 * (`createSnapshotStore(…, { persist: { name: 'dsh.sessions.current' } })`)
 * reads its localStorage key as JSON. INSERTED BEFORE the app's module script
 * so workspace restoration opens exactly the requested session.
 */
export function injectSessionPick(html, sessionId) {
  if (!SESSION_ID_RE.test(sessionId)) return html
  const key = JSON.stringify('dsh.sessions.current')
  const value = JSON.stringify(JSON.stringify({ sessionId }))
  const script = `<script>try{localStorage.setItem(${key},${value})}catch(e){}</script>`
  const at = html.search(/<script\b/i)
  return at === -1 ? script + html : html.slice(0, at) + script + html.slice(at)
}

/**
 * The native page is embedded in a host page that already draws the DSH app
 * sidebar (its own workspace + device list). Hide the duplicate sidebar inside
 * the iframe and let the conversation take the full width.
 *
 * Both 0.3.0 and 0.4.0 use the same CSS-module layout hashes
 * (`*_frame`, `*_sidebarCol`, `*_handle`); the frame is a grid whose first
 * column is the sidebar track, so the override zeroes that track too.
 */
const NATIVE_EMBED_STYLE = [
  '<style id="dsb-native-embed-style">',
  '[class*="_frame"]{grid-template-columns:0px minmax(0,1fr) 0px !important;}',
  '[class*="_frame"]>[class*="_sidebarCol"]{display:none !important;}',
  '[class*="_frame"]>[class*="_handle"]{display:none !important;}',
  '</style>',
].join('')

/** Add the embed chrome style (always) and the session deep-link seed (when known). */
export function injectNativePage(html, sessionId) {
  let out = html
  if (!out.includes('dsb-native-embed-style')) {
    const at = out.search(/<script\b/i)
    out = at === -1 ? NATIVE_EMBED_STYLE + out : out.slice(0, at) + NATIVE_EMBED_STYLE + out.slice(at)
  }
  if (sessionId !== '') out = injectSessionPick(out, sessionId)
  return out
}

export class NativeWebProxy {
  constructor({ bridge, logger = console }) {
    this.bridge = bridge
    this.logger = logger
    /** @type {null | {peerId:string, sessionId:string, origin:string, authority:string, remotePort:number}} */
    this.target = null
    this.proxyPort = 0
    this.tunnelPort = 0
    this.proxyServer = null
    this.tunnelServer = null
    this.started = false
  }

  get publicOrigin() {
    return `http://127.0.0.1:${this.proxyPort}`
  }

  async start() {
    if (this.started) return
    if (this.startingPromise !== undefined) return this.startingPromise
    this.startingPromise = this.#start()
    try { await this.startingPromise } finally { this.startingPromise = undefined }
  }

  async #start() {
    this.proxyServer = http.createServer((req, res) => this.#handleRequest(req, res))
    this.proxyServer.on('upgrade', (req, socket, head) => this.#handleUpgrade(req, socket, head))
    this.proxyServer.on('clientError', (error, socket) => { try { socket.destroy() } catch { /* closed */ } })

    this.tunnelServer = net.createServer((socket) => this.#handleTunnelSocket(socket))
    this.tunnelServer.on('error', (error) => this.logger.warn?.(`[device-bridge] native page tunnel: ${error?.message ?? error}`))

    this.proxyPort = await pickPort(this.proxyServer, DEFAULT_PROXY_PORT)
    this.tunnelPort = await pickPort(this.tunnelServer, DEFAULT_TUNNEL_PORT)
    this.started = true
    this.logger.info?.(`[device-bridge] native page proxy on ${this.publicOrigin} (tunnel :${this.tunnelPort})`)
  }

  stop() {
    this.started = false
    try { this.proxyServer?.close() } catch { /* closed */ }
    try { this.tunnelServer?.close() } catch { /* closed */ }
    this.proxyServer = null
    this.tunnelServer = null
    this.target = null
  }

  /**
   * Point the proxy at a peer's native Web UI. `info` is the trusted
   * `web.native` reply of that peer.
   */
  select(peerId, sessionId, info) {
    const origin = new URL(String(info?.origin ?? ''))
    if (origin.protocol !== 'http:') {
      throw new Error(`原生页面代理目前只支持 http 的远端 DSH（远端是 ${origin.protocol}）`)
    }
    if (typeof info?.port !== 'number' || info.port <= 0) throw new Error('远端 DSH Web 端口未知')
    this.target = {
      peerId,
      sessionId: SESSION_ID_RE.test(String(sessionId)) ? String(sessionId) : '',
      origin: origin.origin,
      authority: origin.host,
      remotePort: info.port,
    }
    const token = typeof info?.token === 'string' ? info.token : ''
    const query = `${token === '' ? '' : `token=${encodeURIComponent(token)}&`}${SESSION_MARKER}=${encodeURIComponent(this.target.sessionId)}`
    return { url: `${this.publicOrigin}/?${query}`, tokenAvailable: token !== '' }
  }

  /** True when a peer has a session selected for the iframe. */
  hasTarget() {
    return this.target !== null
  }

  #upstreamHeaders(source, target) {
    const headers = {}
    for (const [key, value] of Object.entries(source)) {
      if (value === undefined) continue
      if (key === 'host' || key === 'origin' || key === 'referer' || key === 'accept-encoding' || key === 'cookie') continue
      headers[key] = value
    }
    const cookie = upstreamCookieHeader(source.cookie)
    if (cookie !== '') headers.cookie = cookie
    headers.host = target.authority
    if (typeof source.origin === 'string' && source.origin !== '') headers.origin = target.origin
    if (typeof source.referer === 'string' && source.referer !== '') {
      if (source.referer.startsWith(this.publicOrigin)) headers.referer = target.origin + source.referer.slice(this.publicOrigin.length)
      else headers.referer = target.origin + '/'
    }
    // identity so HTML can be buffered and injected; fine for the local tunnel
    headers['accept-encoding'] = 'identity'
    return headers
  }

  #handleRequest(req, res) {
    const target = this.target
    if (target === null) {
      res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
      res.end('原生页面尚未选择目标设备：请回到 DSH 的远端会话，点「原生页面」。')
      return
    }
    let sessionId = ''
    let upstreamPath = req.url ?? '/'
    try {
      const parsed = new URL(upstreamPath, 'http://upstream.invalid')
      const marked = parsed.searchParams.get(SESSION_MARKER)
      if (marked !== null) {
        sessionId = SESSION_ID_RE.test(marked) ? marked : ''
        parsed.searchParams.delete(SESSION_MARKER)
        upstreamPath = parsed.pathname + parsed.search
      }
    } catch { /* malformed URL: pass through as-is */ }

    // No keep-alive pooling over the tunnel: an idle time-shared socket on the
    // loopback tunnel listener can be rubber-stamped by the agent onto a tunnel
    // that has since gone away (observed llhttp "Expected HTTP/" parse errors
    // on the second request). One tunnel per browser request is predictable;
    // upgrade sockets keep their own dedicated tunnel anyway.
    const upstream = http.request({
      host: '127.0.0.1', port: this.tunnelPort, method: req.method ?? 'GET',
      path: upstreamPath, headers: { ...this.#upstreamHeaders(req.headers, target), connection: 'close' },
      agent: false,
    })

    upstream.on('response', (incoming) => this.#relayResponse(res, incoming, sessionId))
    upstream.on('error', (error) => {
      if (!res.headersSent) {
        res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
        res.end(`无法连接远端 DSH 原生页面：${error?.message ?? error}`)
      } else {
        try { res.destroy() } catch { /* closed */ }
      }
    })
    req.on('error', () => { try { upstream.destroy() } catch { /* closed */ } })
    // HEAD/GET bodies are empty; POST bodies stream through.
    req.pipe(upstream)
  }

  #relayResponse(res, incoming, sessionId) {
    const headers = {}
    for (const [key, value] of Object.entries(incoming.headers)) {
      if (value === undefined || HOP_BY_HOP.has(key)) continue
      headers[key] = value
    }
    if (Array.isArray(headers['set-cookie'])) {
      headers['set-cookie'] = headers['set-cookie'].map(namespaceSetCookie)
    } else if (typeof headers['set-cookie'] === 'string') {
      headers['set-cookie'] = namespaceSetCookie(headers['set-cookie'])
    }
    const status = incoming.statusCode ?? 502

    // DSH answers the token login at `/` with `302 Location: ./` and a
    // Set-Cookie. Carry the session marker through it so the following HTML
    // request still knows which session to pre-seed.
    if (sessionId !== '' && status >= 300 && status < 400 && typeof headers.location === 'string' && headers.location !== '') {
      try {
        const absolute = new URL(headers.location, this.publicOrigin)
        if (absolute.host === new URL(this.publicOrigin).host) {
          absolute.searchParams.set(SESSION_MARKER, sessionId)
          headers.location = absolute.pathname + absolute.search
        }
      } catch { /* leave the original Location */ }
    }

    const contentType = String(headers['content-type'] ?? '').toLowerCase()
    if (contentType.startsWith('text/html')) {
      const chunks = []
      incoming.on('data', (chunk) => chunks.push(chunk))
      incoming.on('end', () => {
        try {
          const html = Buffer.concat(chunks).toString('utf8')
          const body = Buffer.from(injectNativePage(html, sessionId), 'utf8')
          headers['content-length'] = String(body.length)
          delete headers['content-encoding']
          res.writeHead(status, incoming.statusMessage ?? undefined, headers)
          res.end(body)
        } catch (error) {
          try { res.destroy(error) } catch { /* closed */ }
        }
      })
      incoming.on('error', () => { try { res.destroy() } catch { /* closed */ } })
      return
    }

    res.writeHead(status, incoming.statusMessage ?? undefined, headers)
    incoming.pipe(res)
    incoming.on('error', () => { try { res.destroy() } catch { /* closed */ } })
  }

  #handleUpgrade(req, socket, head) {
    const target = this.target
    if (target === null) { socket.destroy(); return }
    let upstreamPath = req.url ?? '/'
    try {
      const parsed = new URL(upstreamPath, 'http://upstream.invalid')
      parsed.searchParams.delete(SESSION_MARKER)
      upstreamPath = parsed.pathname + parsed.search
    } catch { /* leave path */ }
    const upstream = http.request({
      host: '127.0.0.1', port: this.tunnelPort, method: req.method ?? 'GET',
      path: upstreamPath, headers: this.#upstreamHeaders(req.headers, target),
    })
    upstream.on('upgrade', (incoming, upstreamSocket, upstreamHead) => {
      const lines = [`HTTP/1.1 101 Switching Protocols`]
      for (let i = 0; i < incoming.rawHeaders.length; i += 2) {
        lines.push(`${incoming.rawHeaders[i]}: ${incoming.rawHeaders[i + 1]}`)
      }
      socket.write(lines.join('\r\n') + '\r\n\r\n')
      if (upstreamHead !== undefined && upstreamHead.length > 0) upstreamSocket.write(upstreamHead)
      if (head !== undefined && head.length > 0) upstreamSocket.write(head)
      upstreamSocket.pipe(socket)
      socket.pipe(upstreamSocket)
      const close = () => { try { upstreamSocket.destroy() } catch { /* closed */ }; try { socket.destroy() } catch { /* closed */ } }
      upstreamSocket.on('error', close)
      socket.on('error', close)
      upstreamSocket.on('close', close)
      socket.on('close', close)
    })
    upstream.on('response', (incoming) => {
      // Refused upgrade (e.g. 401): hand the HTTP response back then close.
      const lines = [`HTTP/1.1 ${incoming.statusCode ?? 502} ${incoming.statusMessage ?? ''}`]
      for (let i = 0; i < incoming.rawHeaders.length; i += 2) {
        lines.push(`${incoming.rawHeaders[i]}: ${incoming.rawHeaders[i + 1]}`)
      }
      socket.write(lines.join('\r\n') + '\r\n\r\n')
      incoming.pipe(socket)
      incoming.on('end', () => { try { socket.end() } catch { /* closed */ } })
    })
    upstream.on('error', () => { try { socket.destroy() } catch { /* closed */ } })
    upstream.end()
  }

  #handleTunnelSocket(socket) {
    const target = this.target
    if (target === null) { socket.destroy(); return }
    let tunnel
    try {
      tunnel = this.bridge.p2p.openTunnel(target.peerId, { host: '127.0.0.1', port: target.remotePort }, {
        onData: (buf) => { try { socket.write(buf) } catch { /* closed */ } },
        onClose: () => { try { socket.end() } catch { /* closed */ } },
      })
    } catch {
      socket.destroy()
      return
    }
    socket.on('data', (buf) => tunnel.write(buf))
    socket.on('close', () => tunnel.end())
    socket.on('error', () => tunnel.end())
    socket.on('end', () => tunnel.end())
  }
}
