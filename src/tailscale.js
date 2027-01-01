/**
 * Standalone Tailscale integration for dsh-device-bridge.
 *
 * Zero external plugin dependencies. Uses the `tailscale` CLI (located via
 * PATH, /Applications/Tailscale.app on macOS, or Homebrew prefixes) to read
 * status (`tailscale status --json`), bring the tailnet interface up/down
 * (`up` / `down`), run browser login (`up` when in NeedsLogin state), and
 * optionally expose this bridge's peer listener via `tailscale funnel`.
 *
 * Two connectivity modes:
 *   - `direct` (recommended): peers connect to http://100.x.x.x:<peerPort> over
 *     Tailscale's WireGuard overlay — P2P encrypted, no bandwidth/traffic cap.
 *   - `funnel`: exposes https://<machine>.<tailnet>.ts.net (fixed public HTTPS
 *     URL) forwarded to 127.0.0.1:<peerPort> using Tailscale Funnel.
 */

import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const CLI_TIMEOUT_MS = 25_000
const UP_TIMEOUT_MS = 45_000

function execFileAsync(file, args, timeoutMs = CLI_TIMEOUT_MS) {
  return new Promise((resolve) => {
    execFile(file, args, {
      timeout: timeoutMs,
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, LC_ALL: 'C' },
    }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === 'number' ? error.code : 1) : 0
      resolve({ code, stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), error: error ? String(error.message) : '' })
    })
  })
}

function runAsync(file, args, timeoutMs = UP_TIMEOUT_MS) {
  return execFileAsync(file, args, timeoutMs)
}

function firstIpv4(list) {
  if (!Array.isArray(list)) return ''
  return list.find((ip) => typeof ip === 'string' && /^\d+\.\d+\.\d+\.\d+$/.test(ip)) ?? ''
}

export function findTailscaleBinary() {
  const candidates = []
  if (process.env.TAILSCALE_BIN) candidates.push(process.env.TAILSCALE_BIN)
  for (const dir of String(process.env.PATH ?? '').split(path.delimiter).filter(Boolean)) {
    candidates.push(path.join(dir, process.platform === 'win32' ? 'tailscale.exe' : 'tailscale'))
  }
  if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
      '/opt/homebrew/bin/tailscale',
      '/usr/local/bin/tailscale',
      '/opt/local/bin/tailscale',
    )
  } else if (process.platform === 'win32') {
    if (process.env['ProgramFiles']) candidates.push(path.join(process.env['ProgramFiles'], 'Tailscale', 'tailscale.exe'))
    if (process.env['ProgramFiles(x86)']) candidates.push(path.join(process.env['ProgramFiles(x86)'], 'Tailscale', 'tailscale.exe'))
  } else {
    candidates.push('/usr/bin/tailscale', '/usr/sbin/tailscale', '/usr/local/bin/tailscale')
  }
  const seen = new Set()
  for (const candidate of candidates) {
    if (!candidate || seen.has(candidate)) continue
    seen.add(candidate)
    try {
      if (fs.statSync(candidate).isFile()) return candidate
    } catch { /* not present */ }
  }
  return ''
}

export class TailscaleAdapter {
  constructor({ store, logger = console }) {
    this.store = store
    this.logger = logger
    this.loginUrl = ''
    this.lastError = ''
    this.loginBusy = false
  }

  get binary() {
    return findTailscaleBinary()
  }

  async #run(args, timeoutMs = CLI_TIMEOUT_MS) {
    const bin = this.binary
    if (!bin) return { code: 127, stdout: '', stderr: '', error: 'tailscale binary not found' }
    return runAsync(bin, args, timeoutMs)
  }

  async readStatus() {
    const bin = this.binary
    if (!bin) {
      return {
        available: false,
        installed: false,
        connected: false,
        backendState: 'NotInstalled',
        hostname: '',
        dnsName: '',
        ipv4: '',
        ipv6: '',
        ips: [],
        tailnet: '',
        version: '',
        peersTotal: 0,
        peersOnline: 0,
        peers: [],
        funnelActive: false,
        funnelTarget: '',
        funnelPublicUrl: '',
        serveActive: false,
        authUrl: '',
        error: '',
      }
    }
    const [verRes, stRes] = await Promise.all([
      this.#run(['version'], 5000),
      this.#run(['status', '--json'], 8000),
    ])
    let parsed = null
    try { parsed = JSON.parse(stRes.stdout || '') } catch { /* invalid json */ }
    const version = (verRes.stdout || '').split('\n')[0].trim()
    if (!parsed) {
      return {
        available: true,
        installed: true,
        connected: false,
        backendState: 'Stopped',
        hostname: '',
        dnsName: '',
        ipv4: '',
        ipv6: '',
        ips: [],
        tailnet: '',
        version,
        peersTotal: 0,
        peersOnline: 0,
        peers: [],
        funnelActive: false,
        funnelTarget: '',
        funnelPublicUrl: '',
        serveActive: false,
        authUrl: stRes.stderr.includes('sudo') ? '' : '',
        error: (stRes.stderr || stRes.stdout || '').trim().slice(0, 240),
      }
    }
    const self = parsed.Self ?? {}
    const ips = Array.isArray(parsed.TailscaleIPs) ? parsed.TailscaleIPs : (Array.isArray(self.TailscaleIPs) ? self.TailscaleIPs : [])
    const ipv4 = firstIpv4(ips)
    const ipv6 = ips.find((ip) => typeof ip === 'string' && ip.includes(':')) ?? ''
    const peersObj = parsed.Peer ?? {}
    const peers = Object.values(peersObj).map((p) => ({
      id: p.ID ?? p.PublicKey,
      hostname: p.HostName ?? '',
      dnsName: p.DNSName ?? '',
      ipv4: firstIpv4(p.TailscaleIPs),
      online: p.Online === true,
      os: p.OS ?? '',
      relay: p.Relay ?? '',
      curAddr: p.CurAddr ?? '',
    }))
    const backendState = String(parsed.BackendState ?? 'Stopped')
    const connected = backendState === 'Running' && self.Online !== false && ipv4 !== ''
    const magicDNSSuffix = String(parsed.MagicDNSSuffix ?? self.DNSName ?? '').replace(/\.$/, '')
    const dnsName = String(self.DNSName ?? '').replace(/\.$/, '')
    const tailnet = magicDNSSuffix || (dnsName.includes('.') ? dnsName.split('.').slice(1).join('.') : '')

    // Probe serve / funnel config (read-only) to know if this bridge is already exposed.
    let funnelActive = false
    let funnelTarget = ''
    let funnelPublicUrl = ''
    let serveActive = false
    const stServe = await this.#run(['serve', 'status', '--json'], 5000)
    if (stServe.code === 0 && stServe.stdout.trim()) {
      try {
        const serveJson = JSON.parse(stServe.stdout)
        const web = serveJson?.Web ?? {}
        for (const [host, config] of Object.entries(web)) {
          for (const [port, handler] of Object.entries(config?.Handlers ?? {})) {
            const proxy = String(handler?.Proxy ?? '')
            if (proxy !== '') {
              serveActive = true
              const proto = serveJson?.AllowFunnel?.[`${host}:${port}`] === true || Object.values(serveJson?.Foreground ?? {}).length > 0 ? 'https' : 'https'
              const url = `${proto}://${host}${port === '443' ? '' : `:${port}`}`
              if (host.toLowerCase().startsWith((self.HostName || '').toLowerCase().split('.')[0]) && /:51888$|:52\d{3}$/.test(proxy)) {
                funnelActive = true
                funnelTarget = proxy
                funnelPublicUrl = url
              } else if (funnelPublicUrl === '') {
                funnelTarget = proxy
                funnelPublicUrl = url
              }
            }
          }
        }
      } catch { /* ignore */ }
    }
    // Fallback: text `tailscale funnel status` shows "https://... (Funnel on)" lines.
    const funText = await this.#run(['funnel', 'status'], 5000)
    if (funText.code === 0 && /\(Funnel on\)/i.test(funText.stdout)) {
      const line = funText.stdout.split('\n').find((l) => /https:\/\//.test(l) && /\/proxy|proxy /.test(l) || /\(Funnel on\)/.test(l)) ?? ''
      const urlMatch = funText.stdout.match(/https:\/\/[a-z0-9-]+\.[a-z0-9.-]+\.ts\.net(?::\d+)?/i)
      if (urlMatch && !funnelActive) {
        funnelActive = true
        funnelPublicUrl = urlMatch[0]
      }
    }

    return {
      available: true,
      installed: true,
      connected,
      backendState,
      hostname: self.HostName ?? '',
      dnsName,
      ipv4,
      ipv6,
      ips,
      tailnet,
      version,
      peersTotal: peers.length,
      peersOnline: peers.filter((p) => p.online).length,
      peers: peers.slice(0, 20),
      funnelActive,
      funnelTarget,
      funnelPublicUrl,
      serveActive,
      authUrl: parsed.AuthURL ?? this.loginUrl ?? '',
      error: this.lastError ?? '',
    }
  }

  async connect(authKey = '') {
    if (!this.binary) throw new Error('未找到 Tailscale 客户端。请先安装 Tailscale（https://tailscale.com/download），安装后回到这里点击连接。')
    const st = await this.readStatus()
    if (st.connected) return this.readStatus()

    const key = String(authKey ?? '').trim()
    if (st.backendState === 'NeedsLogin' || st.backendState === 'NoState' || st.backendState === 'Starting' || key !== '') {
      // Spawn `tailscale up` so if interactive browser auth is needed we can capture AuthURL.
      this.loginBusy = true
      this.lastError = ''
      const args = ['up', '--timeout', '25s']
      if (key !== '') args.push('--authkey', key, '--reset')
      await new Promise((resolve) => {
        const child = spawn(this.binary, args, { stdio: ['ignore', 'pipe', 'pipe'] })
        let out = ''
        let settled = false
        const done = (errText) => {
          if (settled) return
          settled = true
          this.loginBusy = false
          if (errText) this.lastError = errText.slice(0, 300)
          resolve()
        }
        const onData = (chunk) => {
          out += String(chunk)
          const m = out.match(/https:\/\/login\.tailscale\.com\/a\/[a-z0-9]+/i)
          if (m && !this.loginUrl.includes(m[0])) {
            this.loginUrl = m[0]
            this.#openBrowser(m[0])
          }
        }
        child.stdout.on('data', onData)
        child.stderr.on('data', onData)
        child.on('exit', () => done(key !== '' ? out.trim() : ''))
        child.on('error', (e) => done(String(e?.message ?? e)))
        setTimeout(() => {
          try { child.kill() } catch { /* ignore */ }
          done('')
        }, UP_TIMEOUT_MS)
      })
      // Poll for Running state for up to 15 more seconds (daemon transition can take a few seconds).
      const deadline = Date.now() + 15_000
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 1000))
        const now = await this.readStatus()
        if (now.connected) return now
        if (now.authUrl) {
          this.loginUrl = now.authUrl
          this.#openBrowser(now.authUrl)
          break
        }
      }
      const final = await this.readStatus()
      if (!final.connected && key !== '' && final.backendState === 'NeedsLogin' && this.lastError === '') {
        throw new Error('Auth Key 未生效（可能已过期或被使用）。可留空改用浏览器登录，或到 Tailscale 后台重新生成 Auth Key。')
      }
      return final
    }
    // BackendState Stopped -> plain `tailscale up`.
    const res = await this.#run(['up'], UP_TIMEOUT_MS)
    if (res.code !== 0 && !/already running/i.test(res.stderr)) {
      this.lastError = (res.stderr || res.stdout).trim().slice(0, 300)
      // If up requires auth, handle login URL below.
      const urlM = `${res.stdout}\n${res.stderr}`.match(/https:\/\/login\.tailscale\.com\/a\/[a-z0-9]+/i)
      if (urlM) { this.loginUrl = urlM[0]; this.#openBrowser(urlM[0]) }
    }
    const deadline = Date.now() + 15_000
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 1000))
      const now = await this.readStatus()
      if (now.connected) return now
      if (now.authUrl && !this.loginUrl.includes(now.authUrl)) {
        this.loginUrl = now.authUrl
        this.#openBrowser(now.authUrl)
      }
    }
    return this.readStatus()
  }

  async disconnect() {
    if (!this.binary) throw new Error('未安装 Tailscale 客户端')
    const res = await this.#run(['down'], 15_000)
    if (res.code !== 0) throw new Error((res.stderr || res.stdout || 'tailscale down 失败').trim().slice(0, 240))
    this.loginUrl = ''
    return this.readStatus()
  }

  /** Enable Funnel forwarding a public fixed HTTPS URL to this bridge's peer port. */
  async enableFunnel(peerPort) {
    if (!this.binary) throw new Error('未安装 Tailscale 客户端')
    const st = await this.readStatus()
    if (!st.connected) throw new Error('请先连接 Tailscale 后再开启 Funnel')
    const res = await this.#run(['funnel', '--bg', `http://127.0.0.1:${peerPort}`], 30_000)
    const text = `${res.stdout}\n${res.stderr}`
    if (res.code !== 0) {
      if (/funnel.*not (?:enabled|allowed)|is not enabled|enable.*funnel|not in ACL|nodeattrs/i.test(text)) {
        throw new Error('当前 Tailscale 网络尚未开启 Funnel 权限。请点下方「前往 Tailscale 后台开启 Funnel」为你的设备启用 Funnel 功能（开启后会自动获取固定公网 https://...ts.net 地址），然后再点这里。')
      }
      if (/sudo|operation not permitted|access denied/i.test(text)) {
        throw new Error('tailscale funnel 需要管理员权限。请在系统终端执行一次 sudo tailscale funnel --bg 51888（或在 macOS Tailscale 设置里开启 CLI 权限）后重试。')
      }
      throw new Error(text.trim().slice(0, 320) || '开启 Funnel 失败')
    }
    await new Promise((resolve) => setTimeout(resolve, 1500))
    return this.readStatus()
  }

  async disableFunnel() {
    if (!this.binary) throw new Error('未安装 Tailscale 客户端')
    await this.#run(['funnel', 'reset'], 15_000)
    return this.readStatus()
  }

  #openBrowser(url) {
    if (!url) return
    const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open'
    const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url]
    const child = spawn(command, args, { stdio: 'ignore', detached: true })
    child.on('error', () => {})
    child.unref()
  }
}

export const TAILSCALE_DOWNLOAD_URL = 'https://tailscale.com/download'
export const TAILSCALE_ADMIN_URL = 'https://login.tailscale.com/admin/machines'
export const TAILSCALE_ACL_URL = 'https://login.tailscale.com/admin/acls/file'
