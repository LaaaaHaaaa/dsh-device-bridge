/**
 * Durable bridge state: this device's identity, paired peers, and settings.
 * Kept under `$DSH_HOME/device-bridge/state.json` with owner-only permissions.
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { generateIdentity } from './crypto.js'

const DEFAULT_SETTINGS = {
  listenPort: 51888,
  relayUrl: '',
  relayToken: '',
  relayMode: 'self',
  // Optional manual http(s) channel URL that reaches this bridge's peer API
  // (e.g. your own Cloudflare Tunnel / frp / reverse proxy). P2P takes priority.
  providerUrl: '',
  // Active third-party provider: 'auto' | 'tailscale' | 'relay'
  providerKind: 'auto',
  // Tailscale connectivity mode: 'direct' (100.x.x.x mesh IP) | 'funnel'
  tailscaleMode: 'direct',
  autoSyncMemory: false,
  autoFuse: true,
  memoryScopes: ['user', 'shared'],
  heartbeatSeconds: 25,
  fileIgnore: ['.git', 'node_modules', '.DS_Store', 'dist', 'build', '.next', 'target', '.venv', '__pycache__'],
  maxPullBytes: 128 * 1024 * 1024,
  maxPullFiles: 4000,
  stunUrls: ['stun:stun.l.google.com:19302', 'stun:stun.qq.com:3478'],
  turnUrl: '',
  turnUsername: '',
  turnCredential: '',
}

export function dshHome() {
  const configured = process.env.DSH_HOME
  if (typeof configured === 'string' && configured.trim() !== '') return configured
  return path.join(os.homedir(), '.dsh')
}

function ensurePrivateDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  try {
    fs.chmodSync(dir, 0o700)
  } catch {
    /* best effort on platforms without chmod */
  }
}

function writePrivate(file, data) {
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(temp, data, { mode: 0o600 })
  fs.renameSync(temp, file)
  try {
    fs.chmodSync(file, 0o600)
  } catch {
    /* best effort */
  }
}

export class BridgeStore {
  constructor(home = dshHome()) {
    this.dir = path.join(home, 'device-bridge')
    this.file = path.join(this.dir, 'state.json')
    this.mirrorRoot = path.join(this.dir, 'mirrors')
    ensurePrivateDir(this.dir)
    ensurePrivateDir(this.mirrorRoot)
    try {
      // Workspace records store the real path, and /tmp is a symlink on macOS.
      this.mirrorRoot = fs.realpathSync(this.mirrorRoot)
    } catch {
      /* keep the resolved-by-absolute path */
    }
    this.state = this.#load()
    if (this.state.device === null) {
      this.state.device = {
        ...generateIdentity(),
        name: os.hostname() || 'DSH device',
        platform: `${process.platform}-${process.arch}`,
      }
      this.save()
    }
  }

  #load() {
    try {
      const raw = fs.readFileSync(this.file, 'utf8')
      const parsed = JSON.parse(raw)
      return {
        version: 1,
        device: parsed.device ?? null,
        peers: Array.isArray(parsed.peers) ? parsed.peers : [],
        mirrors: Array.isArray(parsed.mirrors) ? parsed.mirrors : [],
        settings: { ...DEFAULT_SETTINGS, ...(parsed.settings ?? {}) },
      }
    } catch {
      return { version: 1, device: null, peers: [], mirrors: [], settings: { ...DEFAULT_SETTINGS } }
    }
  }

  save() {
    writePrivate(this.file, JSON.stringify(this.state, null, 2))
  }

  get device() {
    return this.state.device
  }

  get settings() {
    return this.state.settings
  }

  get peers() {
    return this.state.peers
  }

  get mirrors() {
    return this.state.mirrors
  }

  peer(id) {
    return this.state.peers.find((peer) => peer.id === id)
  }

  updateSettings(patch) {
    if (patch && patch.providerKind === 'zeronews') patch = { ...patch, providerKind: 'auto' }
    const next = { ...this.state.settings }
    for (const [key, value] of Object.entries(patch ?? {})) {
      if (value === undefined) continue
      if (key === 'listenPort') {
        const port = Number(value)
        if (!Number.isInteger(port) || port < 1024 || port > 65535) continue
        next.listenPort = port
        continue
      }
      if (key === 'memoryScopes') {
        if (!Array.isArray(value)) continue
        next.memoryScopes = value.filter((scope) => scope === 'user' || scope === 'shared')
        continue
      }
      if (key === 'fileIgnore') {
        if (!Array.isArray(value)) continue
        next.fileIgnore = value.filter((item) => typeof item === 'string' && item !== '')
        continue
      }
      next[key] = value
    }
    this.state.settings = next
    this.save()
    return next
  }

  renameDevice(name) {
    const trimmed = String(name ?? '').trim()
    if (trimmed === '') return this.state.device
    this.state.device = { ...this.state.device, name: trimmed.slice(0, 60) }
    this.save()
    return this.state.device
  }

  addPeer(peer) {
    this.state.peers = [...this.state.peers.filter((item) => item.id !== peer.id), peer]
    this.save()
    return peer
  }

  removePeer(id) {
    const before = this.state.peers.length
    this.state.peers = this.state.peers.filter((peer) => peer.id !== id)
    if (this.state.peers.length !== before) this.save()
    return this.state.peers.length !== before
  }

  addMirror(mirror) {
    this.state.mirrors = [
      ...this.state.mirrors.filter((item) => !(item.peerId === mirror.peerId && item.remoteWorkspaceId === mirror.remoteWorkspaceId)),
      mirror,
    ]
    this.save()
    return mirror
  }

  removeMirrorsOfPeer(peerId) {
    const removed = this.state.mirrors.filter((item) => item.peerId === peerId)
    this.state.mirrors = this.state.mirrors.filter((item) => item.peerId !== peerId)
    if (removed.length > 0) this.save()
    return removed
  }

  touchPeer(id, patch = {}) {
    const peer = this.peer(id)
    if (peer === undefined) return undefined
    Object.assign(peer, patch, { lastSeenAt: Date.now() })
    this.save()
    return peer
  }
}
