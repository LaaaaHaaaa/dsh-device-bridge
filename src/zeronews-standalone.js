/**
 * Standalone ZeroNews integration for dsh-device-bridge.
 *
 * This module does NOT depend on dsh-mobile-plugin. It talks directly to:
 *   1. The ZeroNews client's own local HTTP API on 127.0.0.1:37271 (read status
 *      and endpoints, start local tunnels), and
 *   2. The official ZeroNews CLI binary (`zeronews`), located in PATH / standard
 *      install locations / `$DSH_HOME/zeronews-run`, or downloaded on demand from
 *      the official download URLs into `$DSH_HOME/zeronews-run`.
 *
 * Note on local ports: DSH's webServer serves on `http://127.0.0.1:<webPort>`,
 * whereas the plugin's peer RPC listener runs on `listenPort` (default 51888)
 * with plain encrypted `/v1/rpc` envelopes. ZeroNews HTTPS tunnels terminate TLS
 * at the provider edge and forward plain HTTP to a local port, so pointing a
 * tunnel at the peer listener (`listenPort`) works directly and is protected by
 * the end-to-end AES-256-GCM envelope encryption on `/v1/rpc` plus the pairing
 * code handshake on `/v1/pair/join`.
 */

import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

const LOCAL_API = 'http://127.0.0.1:37271'
const CLI_TIMEOUT_MS = 25_000
const DOWNLOAD_TIMEOUT_MS = 120_000

const DOWNLOADS = {
  'darwin-arm64': 'https://download.zeronews.cc/macos/arm/zeronews',
  'darwin-x64': 'https://download.zeronews.cc/macos/amd/zeronews',
  'win32-x64': 'https://download.zeronews.cc/windows/x64/zeronews.exe',
  'linux-x64': 'https://download.v2.zeronews.cc/linux/x86_x64/zeronews',
  'linux-arm64': 'https://download.v2.zeronews.cc/linux/arm64/zeronews',
}

function execFileAsync(file, args, options = {}) {
  return new Promise((resolve) => {
    execFile(file, args, {
      timeout: options.timeoutMs ?? CLI_TIMEOUT_MS,
      cwd: options.cwd ?? path.dirname(file),
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === 'number' ? error.code : 1) : 0
      resolve({ code, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })
    })
  })
}

function parseJson(text) {
  const raw = String(text ?? '').trim()
  if (raw === '') return null
  try { return JSON.parse(raw) } catch { /* fall back to braces */ }
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try { return JSON.parse(raw.slice(start, end + 1)) } catch { return null }
}

function sizeBytes(value) {
  const match = String(value ?? '').trim().match(/^([\d.]+)\s*(B|KB|MB|GB|TB|KiB|MiB|GiB|TiB)?$/i)
  if (match === null) return 0
  const n = Number(match[1])
  const unit = (match[2] ?? 'B').toUpperCase()
  const map = { B: 1, KB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12, KIB: 1024, MIB: 1024 ** 2, GIB: 1024 ** 3, TIB: 1024 ** 4 }
  return Math.round(n * (map[unit] ?? 1))
}

function friendlyAuthError(text) {
  const raw = String(text ?? '')
  if (/client count limit|count limit reached|limit reached for this plan|quota/i.test(raw)) {
    return '免费套餐只允许绑定 1 台客户端，名额已被其他设备占用。请到 ZeroNews 控制台「关联客户端」删除旧设备，或升级套餐；也可以在本机「重置本机设置」后用原 client_id 恢复。'
  }
  if (/auth_token.*(expired|invalid)|authtoken.*(expired|invalid)|授权码.*(过期|失效|错误)/i.test(raw)) {
    return '授权码（AuthToken）已过期或无效：请到 ZeroNews 控制台「快速开始」重新复制后再试。'
  }
  return raw.trim().slice(0, 360)
}

/** Direct reader over ZeroNews' own local API + CLI. No third-party plugin required. */
export class StandaloneZeroNews {
  constructor({ store, logger = console }) {
    this.store = store
    this.logger = logger
    this.ownRunDir = path.join(os.homedir(), '.dsh', 'zeronews-run')
    try { this.ownRunDir = path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'device-bridge', 'zeronews') } catch { /* keep */ }
    this.downloadPromise = null
    this.loginProc = null
    this.loginUrl = ''
    this.lastLoginError = ''
    this.statusCache = null
  }

  #workDirFor(binary) {
    // Prefer the binary's own directory: the running client stores config.yml in --workdir.
    return path.dirname(binary)
  }

  /** Find an installed or running ZeroNews binary. Returns { binary, workDir, source } or null. */
  async locate() {
    const existsFile = (p) => { try { return fs.statSync(p).isFile() } catch { return false } }
    const binName = process.platform === 'win32' ? 'zeronews.exe' : 'zeronews'
    if (process.env.ZERONEWS_BIN && existsFile(process.env.ZERONEWS_BIN)) {
      return { binary: process.env.ZERONEWS_BIN, workDir: process.env.ZERONEWS_WORKDIR || path.dirname(process.env.ZERONEWS_BIN), source: 'env' }
    }
    // Running process with --workdir: highest priority because its config.yml is known-good.
    if (process.platform !== 'win32') {
      try {
        const out = await execFileAsync('ps', ['-axo', 'command'], { timeoutMs: 4000 })
        for (const line of out.stdout.split('\n')) {
          const m = line.match(/^\s*(\S*zeronews\S*)\s+.*--workdir\s+("?[^"\s]+"?)/)
          if (m === null) continue
          const bin = m[1].replace(/^['"]|['"]$/g, '')
          const workdir = m[2].replace(/^['"]|['"]$/g, '')
          if (existsFile(bin)) return { binary: bin, workDir: workdir, source: 'running' }
        }
      } catch { /* ps unavailable */ }
    }
    // Shared zero-config directory (may have been created by mobile-plugin or previous runs).
    const shared = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
    const sharedBin = path.join(shared, 'zeronews-run', binName)
    if (existsFile(sharedBin)) return { binary: sharedBin, workDir: path.dirname(sharedBin), source: 'shared-run' }

    const systemPaths = []
    if (process.platform === 'darwin') systemPaths.push('/Applications/zeronews/zeronews')
    if (process.platform === 'win32' && process.env.USERPROFILE) systemPaths.push(path.join(process.env.USERPROFILE, 'zeronews', 'zeronews.exe'))
    for (const entry of String(process.env.PATH ?? '').split(path.delimiter).filter(Boolean)) systemPaths.push(path.join(entry, binName))
    for (const candidate of systemPaths) {
      if (existsFile(candidate)) return { binary: candidate, workDir: path.dirname(candidate), source: 'system' }
    }
    const ownBin = path.join(this.ownRunDir, binName)
    if (existsFile(ownBin)) return { binary: ownBin, workDir: this.ownRunDir, source: 'own-cache' }
    return null
  }

  /** Ensure a CLI binary exists, downloading the official client into our own dir if needed. */
  async ensureBinary() {
    const existing = await this.locate()
    if (existing !== null) return existing
    if (this.downloadPromise !== null) return this.downloadPromise
    this.downloadPromise = (async () => {
      const key = `${process.platform}-${process.arch}`
      const url = DOWNLOADS[key]
      if (!url) throw new Error(`当前平台 ${key} 暂不支持自动下载 ZeroNews 客户端`)
      fs.mkdirSync(this.ownRunDir, { recursive: true, mode: 0o700 })
      const target = path.join(this.ownRunDir, process.platform === 'win32' ? 'zeronews.exe' : 'zeronews')
      const temp = `${target}.${process.pid}.download`
      const response = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) })
      if (!response.ok) throw new Error(`下载 ZeroNews 失败：HTTP ${response.status}`)
      const buffer = Buffer.from(await response.arrayBuffer())
      fs.writeFileSync(temp, buffer, { mode: 0o755 })
      fs.chmodSync(temp, 0o755)
      fs.renameSync(temp, target)
      return { binary: target, workDir: this.ownRunDir, source: 'downloaded' }
    })().finally(() => { this.downloadPromise = null })
    return this.downloadPromise
  }

  async cli(located, args, timeoutMs = CLI_TIMEOUT_MS) {
    return execFileAsync(located.binary, [...args, '--workdir', located.workDir], { timeoutMs })
  }

  async localApi(pathname, timeoutMs = 3500) {
    try {
      const response = await fetch(`${LOCAL_API}${pathname}`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) })
      if (!response.ok) return null
      const data = await response.json()
      return data?.code === 200 ? (data.data ?? data) : null
    } catch {
      return null
    }
  }

  /** Read client status, tunnels, endpoints, devices and traffic without any external plugin. */
  async readAccount() {
    const located = await this.locate()
    const localStatus = await this.localApi('/api/v1/status')
    const runningProcess = localStatus !== null
    if (located === null && !runningProcess) {
      return {
        ok: true,
        available: false,
        source: 'standalone',
        login: false,
        loginPending: false,
        connected: false,
        error: '',
        client: null,
        account: null,
        traffic: null,
        tunnels: [],
        devices: [],
        counts: { devices: 0, tunnels: 0, domains: 0 },
        endpoints: [],
        loginUrl: this.loginUrl,
        hint: '本机尚未安装 ZeroNews 客户端。点击「安装并连接」可自动下载官方客户端，粘贴 AuthToken 或扫码登录。',
      }
    }

    let statusJson = null
    let cliError = ''
    if (located !== null) {
      const res = await this.cli(located, ['status', '--json'], 15_000)
      statusJson = parseJson(res.stdout)
      if (!statusJson) cliError = (res.stderr || res.stdout || '').trim().slice(0, 300)
    }
    const merged = {
      login: statusJson?.login ?? localStatus?.login === true,
      login_pending: statusJson?.login_pending ?? localStatus?.login_pending === true,
      configured: statusJson?.configured ?? localStatus?.configured === true,
      connected: statusJson?.connected ?? localStatus?.connected === true,
      running: statusJson?.running ?? runningProcess,
      client_id: statusJson?.client_id ?? localStatus?.client_id ?? '',
      hostname: statusJson?.hostname ?? localStatus?.hostname ?? os.hostname(),
      os: statusJson?.os ?? localStatus?.os ?? process.platform,
      version: statusJson?.version ?? localStatus?.version ?? '',
      endpoint_count: statusJson?.endpoint_count ?? localStatus?.endpoint_count ?? 0,
      last_pong_at: statusJson?.last_pong_at ?? localStatus?.last_pong_at ?? '',
      plan_name: statusJson?.plan_name ?? localStatus?.plan_name ?? '',
      user_tel: statusJson?.user_tel ?? localStatus?.user_tel ?? '',
      user_id: statusJson?.user_id ?? localStatus?.user_id ?? '',
      client_enabled: statusJson?.client_enabled ?? localStatus?.client_enabled ?? true,
      login_error: statusJson?.login_error ?? localStatus?.login_error ?? '',
    }

    const login = merged.login === true
    const connected = login && merged.connected === true
    const empty = {
      ok: true,
      available: true,
      source: 'standalone',
      login,
      loginPending: merged.login_pending === true || this.loginProc !== null,
      connected,
      error: merged.login_error ? friendlyAuthError(merged.login_error) : (cliError && !login ? friendlyAuthError(cliError) : ''),
      client: {
        login,
        loginPending: merged.login_pending === true,
        connected,
        configured: merged.configured === true,
        clientId: merged.client_id,
        hostname: merged.hostname,
        os: merged.os,
        version: merged.version,
        endpointCount: merged.endpoint_count,
        lastPongAt: merged.last_pong_at,
        clientEnabled: merged.client_enabled !== false,
      },
      account: { planName: merged.plan_name || '', userTel: merged.user_tel || '', userId: merged.user_id || '' },
      traffic: null,
      tunnels: [],
      devices: [],
      counts: { devices: 0, tunnels: 0, domains: 0 },
      endpoints: [],
      loginUrl: this.loginUrl,
      cliPath: located?.binary ?? '',
      workDir: located?.workDir ?? '',
    }
    if (!login || located === null) return empty

    const [trafficRes, tunnelsRes, devicesRes, endpointsApi] = await Promise.all([
      this.cli(located, ['show', 'traffic', '--json'], 15_000),
      this.cli(located, ['show', 'tunnels', '--json'], 15_000),
      this.cli(located, ['show', 'devices', '--json'], 15_000),
      this.localApi('/api/v1/endpoints'),
    ])
    const trafficJson = parseJson(trafficRes.stdout)
    if (trafficJson) {
      const total = trafficJson['总流量'] ?? trafficJson.total ?? ''
      const used = trafficJson['已使用流量'] ?? trafficJson.used ?? ''
      const totalBytes = sizeBytes(total)
      const usedBytes = sizeBytes(used)
      empty.traffic = { total, used, totalBytes, usedBytes, over: totalBytes > 0 && usedBytes >= totalBytes }
    }

    const tunnelJson = parseJson(tunnelsRes.stdout)
    const tunnelItems = Array.isArray(tunnelJson?.items) ? tunnelJson.items : []
    empty.tunnels = tunnelItems.map((item) => {
      const rules = Array.isArray(item.route_rules) ? item.route_rules : []
      let local = ''
      for (const rule of rules) {
        for (const fw of rule.forward_rules ?? []) {
          for (const be of fw.load_balance_policy?.backend_endpoints ?? []) {
            if (be?.local_port) { local = `${be.local_ip || '127.0.0.1'}:${be.local_port}`; break }
          }
          if (local) break
        }
        if (local) break
      }
      const subdomain = item.subdomain ?? ''
      const rootDomain = item.root_domain?.domain ?? ''
      return {
        id: item.id,
        type: String(item.type ?? '').toUpperCase(),
        status: String(item.status ?? '').toLowerCase(),
        enabled: item.enabled !== false,
        bw: Number(item.bw) || 0,
        domain: subdomain !== '' && rootDomain !== '' ? `${subdomain}.${rootDomain}` : (item.self_hosted_domain || ''),
        local,
        throttled: item.is_throttled === true,
      }
    })
    const deviceJson = parseJson(devicesRes.stdout)
    const deviceItems = Array.isArray(deviceJson?.items) ? deviceJson.items : []
    empty.devices = deviceItems.map((d) => ({ id: d.id, name: d.name, online: d.is_online === true || d.effective_online === true, version: d.version }))
    empty.counts = {
      devices: Number(deviceJson?.total) || empty.devices.length,
      tunnels: Number(tunnelJson?.total) || empty.tunnels.length,
      domains: 0,
    }
    const endpointItems = Array.isArray(endpointsApi?.items) ? endpointsApi.items : []
    empty.endpoints = endpointItems.filter((e) => String(e.status ?? '').toLowerCase() === 'active').map((e) => ({
      tunnelId: e.tunnel_id,
      domain: e.domain,
      localPort: e.local_port,
      localIp: e.local_ip,
      bw: e.bw,
    }))
    return empty
  }

  /** Start the local client daemon if not already running. */
  async #ensureDaemonRunning(located) {
    const health = await this.localApi('/api/v1/status', 1500)
    if (health !== null && health.login === true) return true
    // Spawn detached `zeronews start` so the daemon outlives the CLI child process.
    const child = spawn(located.binary, ['start', '--workdir', located.workDir], {
      cwd: located.workDir,
      detached: true,
      stdio: 'ignore',
    })
    child.on('error', () => {})
    child.unref()
    // Wait for local API to come up and cloud to connect.
    const deadline = Date.now() + 35_000
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 1000))
      const st = await this.localApi('/api/v1/status', 1500)
      if (st !== null && st.login === true && st.connected === true) return true
    }
    const cliSt = await this.cli(located, ['status', '--json'], 8000)
    const parsed = parseJson(cliSt.stdout)
    return parsed?.login === true
  }

  /**
   * Ensure an active HTTPS tunnel exists pointing at `targetPort` on 127.0.0.1.
   * Reuses an existing tunnel via `tunnel <id> set-local` when one is present so
   * free-plan tunnel quota is never wasted.
   */
  async ensureTunnelPointingTo(targetPort) {
    const located = await this.ensureBinary()
    await this.#ensureDaemonRunning(located)
    const state = await this.readAccount()
    if (!state.login) throw new Error('ZeroNews 尚未登录：请粘贴 AuthToken 连接，或点击「浏览器登录」完成授权')
    const active = state.tunnels.find((t) => t.enabled !== false && t.type === 'HTTPS') ?? null
    if (active !== null) {
      const { port } = (() => {
        const s = String(active.local ?? '')
        const c = s.lastIndexOf(':')
        return { port: c > 0 ? Number(s.slice(c + 1)) : 0 }
      })()
      if (port !== targetPort) {
        await this.setTunnelLocal(active.id, '127.0.0.1', targetPort)
      }
      return { tunnelId: active.id, domain: active.domain }
    }
    // Create one HTTPS tunnel to the requested port.
    const res = await this.cli(located, ['add', 'https', `--port=${targetPort}`, '--json'], 25_000)
    const parsed = parseJson(res.stdout)
    if (parsed && (parsed.ok === false || parsed.error)) {
      throw new Error(friendlyAuthError(parsed.error || JSON.stringify(parsed)))
    }
    // Poll local endpoints for up to 15s.
    const deadline = Date.now() + 15_000
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 1200))
      const eps = await this.localApi('/api/v1/endpoints')
      const item = (eps?.items ?? []).find((e) => String(e.status ?? '').toLowerCase() === 'active' && Number(e.local_port) === targetPort)
      if (item) return { tunnelId: item.tunnel_id, domain: item.domain }
    }
    if (res.code !== 0) throw new Error(friendlyAuthError(res.stderr || res.stdout || '创建隧道失败'))
    const after = await this.readAccount()
    const created = after.tunnels[0]
    if (created) return { tunnelId: created.id, domain: created.domain }
    throw new Error('隧道已提交创建，但暂未在本地端点列表中出现，请稍等几秒后刷新状态')
  }

  async setTunnelLocal(tunnelId, host, port) {
    const located = await this.ensureBinary()
    const res = await this.cli(located, ['tunnel', String(tunnelId), 'set-local', String(host), String(port), '--json'], 20_000)
    const parsed = parseJson(res.stdout)
    if (res.code !== 0 || parsed?.ok === false || (parsed?.error && parsed.error !== '')) {
      throw new Error(friendlyAuthError(parsed?.error || res.stderr || res.stdout || '修改隧道落点失败'))
    }
  }

  /** Connect with AuthToken (authtoken <token>) or start the daemon if already logged in. */
  async connect(token = '') {
    const located = await this.ensureBinary()
    const cleanToken = String(token ?? '').trim()
    if (cleanToken !== '') {
      const res = await this.cli(located, ['authtoken', cleanToken], 20_000)
      const detail = `${res.stdout}\n${res.stderr}`.trim()
      if (/already exists|token update ignored|already been set/i.test(detail)) {
        throw new Error('本机已有 ZeroNews 配置，AuthToken 被忽略（官方保护逻辑）。如需换号，请先点「重置本机设置」后再填写新 AuthToken。')
      }
      if (res.code !== 0 || /auth client failed|invalid authtoken|auth_token.*(invalid|expired)/i.test(detail)) {
        throw new Error(friendlyAuthError(detail || 'AuthToken 验证失败'))
      }
    }
    // If already logged in or token just applied, start daemon and ensure a tunnel to this bridge's peer port.
    const targetPort = Number(this.store.settings.listenPort) || 51888
    const bridgeTunnel = await this.ensureTunnelPointingTo(targetPort)
    return { ok: true, ...bridgeTunnel }
  }

  /** Start interactive browser login (spawns `zeronews login`, captures the confirm URL). */
  async startBrowserLogin() {
    const located = await this.ensureBinary()
    if (this.loginProc !== null) return { ok: true, pending: true, url: this.loginUrl }
    return new Promise((resolve) => {
      const child = spawn(located.binary, ['login', '--client', 'DeepSeek', '--workdir', located.workDir], {
        cwd: located.workDir,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      this.loginProc = child
      let buffer = ''
      let settled = false
      const finish = (result) => { if (!settled) { settled = true; resolve(result) } }
      const onChunk = (chunk) => {
        buffer += String(chunk)
        const urlMatch = buffer.match(/https:\/\/[^\s"'<>)\]]*(?:login|auth|bind|confirm|oauth)[^\s"'<>)\]]*/i)
          ?? buffer.match(/https:\/\/user\.zeronews\.cc\/[^\s"'<>)\]]+/i)
        if (urlMatch && !this.loginUrl.includes(urlMatch[0])) {
          this.loginUrl = urlMatch[0]
          this.#openBrowser(urlMatch[0])
          finish({ ok: true, pending: true, url: this.loginUrl })
        }
      }
      child.stdout.on('data', onChunk)
      child.stderr.on('data', onChunk)
      child.on('exit', (code) => {
        this.loginProc = null
        if (!settled) {
          this.lastLoginError = friendlyAuthError(buffer)
          finish({ ok: code === 0, pending: false, error: code === 0 ? '' : (friendlyAuthError(buffer) || `login 退出码 ${code}`), url: this.loginUrl })
        }
      })
      child.on('error', (error) => {
        this.loginProc = null
        finish({ ok: false, pending: false, error: String(error?.message ?? error) })
      })
      setTimeout(() => {
        if (!settled) finish({ ok: true, pending: true, url: this.loginUrl || '', message: '登录进程已启动，请留意系统浏览器是否弹出 ZeroNews 登录确认页。' })
      }, 8000)
    })
  }

  #openBrowser(url) {
    if (!url) return
    const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open'
    const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url]
    const child = spawn(command, args, { stdio: 'ignore', detached: true })
    child.on('error', () => {})
    child.unref()
  }

  /** Stop the provider daemon (`zeronews shutdown`) without deleting config/identity. */
  async disconnect() {
    const located = await this.locate()
    if (located !== null) {
      await this.cli(located, ['shutdown'], 10_000)
    } else {
      // Fallback: try local API shutdown or HTTP-less cleanup if binary not on disk.
      await fetch(`${LOCAL_API}/api/v1/shutdown`, { method: 'POST', signal: AbortSignal.timeout(3000) }).catch(() => {})
    }
    return { ok: true }
  }

  /** Full local reset: `zeronews reset` clears local config/token/workdir. */
  async purge() {
    const located = await this.locate()
    if (located === null) {
      return { ok: true, note: '本机未找到 ZeroNews 二进制，无需清理配置' }
    }
    const res = await this.cli(located, ['reset'], 90_000)
    if (res.code !== 0) {
      throw new Error(friendlyAuthError(res.stderr || res.stdout || `reset 退出码 ${res.code}（若需管理员权限，请在终端手动执行 zeronews reset）`))
    }
    this.loginUrl = ''
    this.lastLoginError = ''
    return { ok: true }
  }
}

export const ZERO_NEWS_CONSOLE_URL = 'https://user.zeronews.cc/login?agent=14ad108deb4142228c8607acd2f2aac2'
export const ZERO_NEWS_SUBSCRIBE_URL = 'https://user.zeronews.cc/user_center'
