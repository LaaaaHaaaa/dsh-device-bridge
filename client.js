/**
 * dsh-device-bridge — Client half.
 *
 * The fused workspace tree occupies the normal sidebar workspace seat, so remote
 * devices share the same list as local workspaces. A small "设备设置" panel owns
 * pairing, fingerprints, relay configuration, memory sync and handoff.
 *
 * The page never talks to another device directly: the Host perfoms every peer
 * call and exposes a narrow same-origin API at /plugins/dsh-device-bridge/api.
 */

window.__ModuleLoader__.load({
  id: 'dsh-device-bridge',
  factory(require) {
    const React = require('react')
    let ReactDOM = null
    try { ReactDOM = require('react-dom') } catch { ReactDOM = null }
    const h = React.createElement
    let uiPrimitives = null
    try {
      uiPrimitives = require('@deepseek-ai/dsh-client-ui-primitives/client')
    } catch {
      uiPrimitives = null
    }
    const {
      useCallback,
      useEffect,
      useMemo,
      useRef,
      useState,
    } = React

    const NS = 'deviceBridge'
    const PKG = 'dsh-device-bridge'
    let pluginCtx = null
    const FAVORITES_STORAGE_KEY = 'dsh-device-bridge.favorite-sessions.v1'
    const PINNED_WORKSPACES_STORAGE_KEY = 'dsh-device-bridge.pinned-workspaces.v1'
    const VIEW_OPTIONS_STORAGE_KEY = 'dsh-device-bridge.view-options.v1'
    function readViewOptions() {
      try {
        const v = JSON.parse(localStorage.getItem(VIEW_OPTIONS_STORAGE_KEY) ?? '{}')
        return {
          groupMode: v.groupMode === 'flat' ? 'flat' : 'device',
          archivedFilter: ['hide', 'show', 'only'].includes(v.archivedFilter) ? v.archivedFilter : 'hide',
          onlyFilter: ['all', 'pinned', 'running'].includes(v.onlyFilter) ? v.onlyFilter : 'all',
        }
      } catch {
        return { groupMode: 'device', archivedFilter: 'hide', onlyFilter: 'all' }
      }
    }
    function readStoredIdSet(key) {
      try {
        const parsed = JSON.parse(localStorage.getItem(key) ?? '[]')
        return new Set(Array.isArray(parsed) ? parsed.filter((id) => typeof id === 'string') : [])
      } catch {
        return new Set()
      }
    }
    function writeStoredIdSet(key, ids) {
      try { localStorage.setItem(key, JSON.stringify([...ids])) } catch { /* storage unavailable */ }
    }
    const bridgeUi = {
      selection: null,
      pendingSelection: null,
      pendingPair: false,
      activeRemoteSession: null,
      favorites: readStoredIdSet(FAVORITES_STORAGE_KEY),
      listeners: new Set(),
      emit(event) {
        for (const listener of [...this.listeners]) {
          try {
            listener(event)
          } catch {
            /* a stale page must not break the sidebar */
          }
        }
      },
      select(selection) {
        this.selection = selection
        this.pendingSelection = selection
        this.emit({ type: 'selection', selection })
      },
      openRemoteSession(payload) {
        // payload: { peer, workspaceId, id, title, peerName, workspaceTitle }
        this.activeRemoteSession = payload
        bridgeUi.emit({ type: 'remote-session', active: payload })
        try {
          // Switch main area back to the normal Conversation panel (not the settings page).
          pluginCtx?.layout?.selectPanel?.(null)
        } catch { /* layout not ready */ }
      },
      closeRemoteSession() {
        if (this.activeRemoteSession === null) return
        this.activeRemoteSession = null
        bridgeUi.emit({ type: 'remote-session', active: null })
      },
      requestPair() {
        this.pendingPair = true
        this.emit({ type: 'pair' })
      },
      toggleFavorite(peer, sessionId) {
        const key = `${peer}:${sessionId}`
        const next = new Set(this.favorites)
        if (next.has(key)) next.delete(key)
        else next.add(key)
        this.favorites = next
        writeStoredIdSet(FAVORITES_STORAGE_KEY, next)
        this.emit({ type: 'favorites', favorites: next })
      },
      isFavorite(peer, sessionId) {
        return this.favorites.has(`${peer}:${sessionId}`)
      },
      subscribe(listener) {
        this.listeners.add(listener)
        return () => this.listeners.delete(listener)
      },
    }

    const EN = {
      nav: 'Device settings',
      title: 'Devices & handoff',
      subtitle: 'Pairing, relay, memory sync and session handoff for the fused workspace list.',
      tabWorkspaces: 'Remote sessions',
      tabDevices: 'Devices & security',
      tabSync: 'Sync & handoff',
      sessionTab: 'Session',
      refresh: 'Refresh',
      addDevice: 'Add device',
      local: 'This machine',
      allDevices: 'All devices',
      offline: 'Offline',
      online: 'Online',
      relayOnline: 'Relay online',
      relayOffline: 'Relay offline',
      relayUnset: 'No relay',
      loading: 'Loading…',
      loadingWorkspaces: 'Reading workspaces…',
      emptyWorkspaces: 'No workspaces yet',
      emptyWorkspacesHint: 'Create a workspace in this DSH, or pair another computer to see its projects here.',
      emptySessions: 'No sessions in this workspace',
      emptySessionsHint: 'Start a session on that machine and it appears here.',
      selectWorkspace: 'Select a workspace',
      selectWorkspaceHint: 'Pick a workspace on the left to see its sessions.',
      sessionCount: '{n} sessions',
      files: 'Files',
      pullWorkspace: 'Pull to local',
      newSession: 'New session here',
      openLocal: 'Open in DSH',
      back: 'Back',
      send: 'Send',
      sending: 'Sending…',
      messagePlaceholder: 'Write a prompt. It runs on the selected machine.',
      sessionEmpty: 'No messages yet',
      sessionRunning: 'Running',
      sessionIdle: 'Idle',
      remoteError: 'This device is unreachable',
      deviceName: 'Device name',
      rename: 'Rename',
      save: 'Save',
      saved: 'Saved',
      cancel: 'Cancel',
      fingerprint: 'Fingerprint',
      addresses: 'LAN addresses',
      port: 'Peer port',
      pairedAt: 'Paired',
      lastSeen: 'Last seen',
      never: 'never',
      ping: 'Test',
      pinging: 'Testing…',
      remove: 'Remove',
      removeConfirm: 'Remove {name}? The other machine must pair again.',
      noPeers: 'No paired devices',
      noPeersHint: 'Generate a pairing code here and enter it on the other computer.',
      pairing: 'Pair a device',
      pairingHint: 'Pairing is a one-time handshake. Both machines derive the same key locally; the relay only forwards encrypted frames.',
      createCode: 'Show a pairing code on this machine',
      generate: 'Generate code',
      generating: 'Generating…',
      codeLabel: 'Pairing code',
      codeHint: 'Enter this code on the other computer. It expires in {time}.',
      copyInvite: 'Copy invitation',
      copied: 'Copied',
      joinTitle: 'Enter a code from the other machine',
      joinHint: 'If both computers are on the same LAN, leave the relay empty. Across the internet, enter the same relay address on both sides first.',
      codePlaceholder: 'Pairing code',
      relayPlaceholder: 'https://relay.example.com',
      invitePlaceholder: 'Optional: paste invitation JSON for a direct LAN pair',
      join: 'Pair',
      joining: 'Pairing…',
      relay: 'Relay',
      relayHint: 'Priority: P2P first, then Tailscale mesh/Funnel addresses, LAN direct addresses, and only then this self-hosted relay.',
      p2pHint: 'P2P is tried first: WebRTC data channels over STUN/TURN. If no direct candidate is found, the bridge falls back to the relay automatically.',
      relayMode: 'Relay type',
      relaySelf: 'Self-hosted',
      relayOperator: 'Operator',
      relayToken: 'Relay token',
      relayTokenPlaceholder: 'optional shared secret',
      relaySaved: 'Relay settings saved',
      selfRelay: 'Self-hosted relay (optional)',
      selfRelayUrl: 'Self-hosted relay URL',
      providerConnected: 'Connected',
      providerDisconnected: 'Disconnected',
      providerNotLoggedIn: 'Not signed in',
      providerLoggingIn: 'Waiting for browser confirmation…',
      providerUnavailable: 'Client not installed',
      providerDevicesOnline: 'Devices online',
      providerRouteWarn: 'Routing will move the tunnel away from its current target. The previous target is saved and can be restored in one click.',
      providerConnect: 'Connect',
      providerStop: 'Stop connection',
      providerWorking: 'Working…',
      providerLoginPending: 'Browser login confirmation pending…',
      providerManualUrl: 'Manual tunnel / provider URL',
      providerManualHint: 'If you already have a public HTTPS address that reaches this bridge (e.g. another tunnel provider or self-hosted reverse proxy), paste it here as an additional provider route.',
      providerActionDone: 'Provider updated',
      providerStopConfirmTitle: 'Stop provider connection?',
      providerStopConfirm: 'The tunnel stops and Device Bridge stops using the provider until you reconnect.',
      wqCardTitle: 'Workspace query (AI)',
      wqExplain: 'Tell the AI in any chat prompt which workspaces hold the answers — e.g. "You can check workspace 工作区 其他 for server environment info". When the AI calls workspace_query, this machine automatically creates a research session inside that workspace, collects the materials and returns the findings back to the AI.',
      wqSendGuide: 'Send guide to current chat',
      wqCopyGuide: 'Copy guide prompt',
      wqSendHint: 'Sends a workspace availability guide as a user message into your currently open chat so the AI immediately knows what it can query.',
      wqCopiedGuide: 'Workspace guide prompt copied to clipboard',
      wqAvailableList: 'Queryable workspaces ({n})',
      wqEmptyHint: 'Add a workspace on this computer or pair another computer to expose its workspaces.',
      wqCopyOne: 'Copy prompt',
      wqTestBtn: 'Try it',
      wqCopiedOne: 'Prompt for "{name}" copied',
      wqFillBelow: 'Selected "{name}" below — type your question and run.',
      wqManualTitle: 'Run a query directly',
      wqManualSub: 'Optional manual test of the workspace query pipeline',
      wqManualWsLabel: 'Target workspace',
      wqManualQLabel: 'Question / materials to collect',
      wqManualQPlaceholder: 'e.g. Check server environment, deployment scripts and ports in this workspace',
      wqRunBtn: 'Run query',
      wqQuerying: 'Collecting…',
      wqQueryingHint: 'Creating a session in the target workspace and waiting for the research agent to finish…',
      wqPartial: 'Timed out (partial)',
      wqComplete: 'Completed',
      wqOpenSession: 'Open research session',
      enterQueryFirst: 'Please enter the question to investigate',
      noCurrentSessionHint: 'No active local chat is open. Open a chat or use "Copy guide prompt" instead.',
      guideSent: 'Guide prompt sent to your current chat',
      pairingHintTailscale: 'With Tailscale connected on both computers, just generate a code on one side and enter it on the other — no relay server or JSON needed.',
      tsDetectedDevices: 'Detected on Tailscale',
      tsPeerWaiting: 'Waiting to pair',
      tsPeerIdle: 'Bridge online (no active code)',
      tsPairNow: 'Pair with this computer',
      tsPairByCode: 'Pair using code above',
      tsScanning: 'Scanning Tailscale…',
      tsScanButton: 'Re-scan Tailscale',
      tsOwnerReadyHint: 'Tell the other computer to open “Cross-device → Pair device → Enter the code on the other computer” and type this code. If both are on Tailscale, no relay address is required.',
      tsNeedCodeHint: 'Enter the pairing code generated on {name} above first (or click 在本机显示配对码 on that computer).',
      joinTsHint: 'Plug in the pairing code from the other computer. The plugin will automatically look for it over Tailscale (and LAN).',
      tsAdvancedPairOptions: 'Advanced: relay address / invite JSON (optional)',
      optionalLabel: 'optional',
      tsNodeNoBridgeHint: '— Tailscale is online, but device-bridge port is unreachable (plugin not running there or Windows firewall blocking)',
      tsCopyFirewallCmd: 'Copy firewall fix',
      tsManualIpPlaceholder: 'Manual Tailscale IP, e.g. 100.115.90.127',
      tsCheckThisIp: 'Check this IP',
      tsNoNodesSeen: 'No other online Tailscale nodes were found on this network.',
      connDirect: 'Direct',
      connTunnel: 'Tunnel',
      connRelay: 'Relay',
      connDescP2P: 'WebRTC P2P encrypted direct channel — peer-to-peer, no relay traffic',
      connDescTailscale: 'Tailscale mesh direct (WireGuard encrypted virtual LAN)',
      connDescDirect: 'LAN / HTTP direct connection',
      connDescTunnel: 'Provider tunnel channel',
      connDescRelay: 'Forwarded through self-hosted relay server',
      reconnectingPeer: 'Connecting to this computer…',
      closeRemoteView: 'Close',
      workspacePathLabel: 'Working directory',
      remoteThinking: 'Working on the remote computer…',
      remoteComposerPlaceholder: 'Send a message to this remote session…',
      remoteSentTo: 'Runs on',
      queryDone: 'Collected materials from "{name}"',
      callsSection: 'Calls to other computers',
      callMethodWorkspaceQuery: 'Workspace query',
      callMethodWorkspacesList: 'Workspace list',
      callMethodWorkspacesRename: 'Rename workspace',
      callMethodSessionsEvents: 'Read conversation',
      callMethodSessionsPrompt: 'Send message',
      callMethodSessionsCreate: 'New session',
      callMethodSessionsState: 'Session state',
      callMethodSessionsRename: 'Rename session',
      callMethodSessionsArchive: 'Archive session',
      callMethodSessionsUnarchive: 'Unarchive session',
      callMethodSessionsPin: 'Pin session',
      callMethodSessionsFork: 'Fork session',
      callMethodSessionsRead: 'Mark read',
      callMethodFilesList: 'List files',
      callMethodFilesRead: 'Read file',
      callMethodMemorySync: 'Sync memory',
      callMethodPing: 'Ping',
      callMethodDeviceInfo: 'Device info',
      providerCardTitle: 'Service provider & transport',
      provTabAuto: 'Auto',
      provTabAutoSub: 'P2P-first auto',
      provTabRelay: 'Self-hosted',
      provTabRelayConfigured: 'Configured',
      provTabRelayEmpty: 'Not set',
      providerNotInstalledShort: 'Not installed',
      providerStopped: 'Stopped',
      p2pActiveCount: '{n} P2P active',
      p2pStandby: 'P2P ready',
      provActiveLabel: 'Current:',
      provPathLabel: 'Route priority',
      transportStep_p2p: 'P2P direct (zero quota)',
      transportStep_provider: 'Provider channel',
      transportStep_lan: 'LAN direct',
      transportStep_relay: 'Self-hosted relay',
      providerSwitched: 'Switched to {name}',
      provManageBtn: 'Manage →',
      provAutoExplain: 'Auto mode always tries P2P first (zero provider quota). When Tailscale is connected, its mesh/Funnel addresses are shared with paired devices for signaling and fallback. Click "Manage" on a tile or a segment above to configure it.',
      tsNotInstalledSub: 'Tailscale client not found',
      tsInstallHint: 'Tailscale client is not installed on this machine. Install it (free), sign in, and return here to connect with one click.',
      tsDownloadBtn: 'Download Tailscale',
      providerRefreshBtn: 'Refresh',
      tsIpv4Label: 'Mesh IPv4',
      tsTailnetLabel: 'Tailnet',
      tsPeersLabel: 'Nodes online',
      tsDirectAddrLabel: 'Direct bridge URL',
      tsModeLabel: 'Connection mode',
      tsModeDirect: 'Mesh direct (recommended)',
      tsModeFunnel: 'Public Funnel URL',
      tsDirectReady: 'Ready — direct URLs shared',
      tsPendingStart: 'Start Tailscale to activate',
      tsDirectShortOk: 'Mesh ready',
      tsAutoIdleHint: 'Mesh offline; start Tailscale to auto-join',
      tsModeDirectHint: 'Two machines in the same Tailnet connect directly via 100.x.x.x over encrypted WireGuard — no metered bandwidth, works with P2P.',
      tsModeFunnelHint: 'Exposes a fixed public https://<machine>.<tailnet>.ts.net URL that forwards to this bridge (Tailscale Funnel).',
      tsFunnelTitle: 'Tailscale Funnel',
      tsFunnelOn: 'Enabled',
      tsFunnelOff: 'Disabled',
      tsEnableFunnel: 'Enable Funnel',
      tsDisableFunnel: 'Disable Funnel',
      tsOpenAclConsole: 'Funnel settings',
      tsFunnelHelp: 'Funnel must be enabled once for your tailnet in Tailscale Admin. If enabling fails, click "Funnel settings" → add nodeAttrs funnel for your user, then click Enable Funnel again.',
      tsAuthKeyPlaceholder: 'Auth Key (optional; leave blank to sign in via browser)',
      tsAuthPendingHint: 'A Tailscale browser sign-in page was opened (or is waiting in your browser). Please approve the machine to finish connecting.',
      tsStopConfirmTitle: 'Disconnect Tailscale?',
      tsStopConfirm: 'Runs `tailscale down` on this machine; the Tailnet link pauses until you connect again.',
      tsLoginBtn: 'Sign in via browser',
      tsOpenAuthLink: 'Open login link',
      tsOpenAdmin: 'Admin console',
      provUseRelayBtn: 'Use this relay',
      provRelayActive: 'In use',
      security: 'Security model',
      securityBody: 'Each pair derives an X25519 shared secret and a per-peer AES-256-GCM key. The relay sees only device ids, frame sizes and timestamps. Compare fingerprints out of band when pairing across an untrusted network.',
      memory: 'Memory',
      memoryAvailable: 'dsh-engram detected',
      memoryMissing: 'dsh-engram not detected. Memory sync is unavailable until the memory plugin is enabled.',
      memoryScopes: 'Scopes',
      scopeUser: 'User',
      scopeShared: 'Shared',
      pullMemory: 'Pull memory here',
      pushMemory: 'Push memory there',
      syncing: 'Syncing…',
      syncDone: 'Sync finished',
      syncFailed: 'Sync failed',
      selectPeer: 'Select a device',
      filesTitle: 'Workspace files',
      filesHint: 'Copy a remote workspace into a local mirror under $DSH_HOME/device-bridge/mirrors. Generation is read-only on the remote side.',
      pull: 'Pull workspace',
      pulling: 'Pulling…',
      pullDone: 'Pulled {files} files ({bytes}) to {path}',
      handoff: 'Session handoff',
      handoffHint: 'Carry the recent context of a local session into a new session on another machine (the hive-style “let the other computer help” path).',
      sourceSession: 'Local session',
      targetWorkspace: 'Target workspace',
      instruction: 'Extra instruction',
      instructionPlaceholder: 'Optional: what should the other machine do next?',
      handoffButton: 'Hand off',
      handingOff: 'Handing off…',
      handoffDone: 'Created session {id} on the other machine',
      pickSession: 'Pick a local session',
      pickWorkspace: 'Pick a workspace',
      noSelection: 'Nothing selected',
      pairingWait: 'Waiting for the other machine…',
      paired: 'Paired with {name}',
      statusError: 'Could not read bridge status',
      retry: 'Retry',
      unknown: 'Unknown',
      bytes: 'B',
      kb: 'KB',
      mb: 'MB',
      sessionPicker: 'Recent sessions',
      workspaceSection: 'Workspaces',
      search: 'Search',
      searchPlaceholder: 'Search workspaces and sessions',
      addWorkspace: 'Add workspace',
      noMatches: 'Nothing matches',
      justNow: 'just now',
      minutesAgo: '{n}m',
      hoursAgo: '{n}h',
      daysAgo: '{n}d',
      ungrouped: 'Ungrouped',
      sessionsExpand: 'Show {n} more sessions',
      sessionsCollapse: 'Show less',
      sessionsEmpty: 'No sessions yet',
      pinnedSection: 'Pinned',
      favorites: 'Favorites',
      favorite: 'Add to favorites',
      unfavorite: 'Remove from favorites',
      pin: 'Pin',
      unpin: 'Unpin',
      archive: 'Archive',
      unarchive: 'Unarchive',
      rename: 'Rename',
      fork: 'Fork session',
      markRead: 'Mark as read',
      markUnread: 'Mark as unread',
      copyId: 'Copy session ID',
      viewOptions: 'View options',
      groupBy: 'Group by',
      groupByDevice: 'By device',
      groupByFlat: 'Flat list',
      showArchived: 'Show archived',
      archivedOnly: 'Archived only',
      filterPinned: 'Pinned only',
      filterRunning: 'In progress only',
      filterAll: 'All sessions',
      filterBy: 'Filter by',
      hideArchived: 'Hide archived',
      archiveAllSessions: 'Archive all sessions',
      copyPath: 'Copy folder path',
      confirm: 'Confirm',
      statusRunning: 'In progress',
      statusWaitingApproval: 'Waiting for approval',
      statusPlanReview: 'Plan review',
      statusWaitingAnswer: 'Waiting for answer',
      statusUnread: 'Unread',
      statusFailed: 'Failed',
      sessionMenu: 'Session actions',
      workspaceMenu: 'Workspace actions',
      actions: 'Actions',
      more: 'More',
      close: 'Close',
      save: 'Save',
      fieldSessionName: 'Session name',
      fieldWorkspaceName: 'Workspace name',
      fieldPrompt: 'First message',
      renameSessionTitle: 'Rename session',
      renameWorkspaceTitle: 'Rename workspace',
      deleteWorkspaceTitle: 'Remove workspace',
      deleteWorkspaceDesc: 'Remove "{name}" from the workspace list. Session logs are kept.',
      delete: 'Remove',
      deletePending: 'Removing workspace…',
      archiveConfirmTitle: 'Stop and archive this session?',
      archiveConfirmDesc: '"{title}" still has running work. Archiving stops it first. You can restore it later with the archived filter.',
      archiveConfirmAction: 'Stop and archive',
      archivePending: 'Archiving…',
      archivedToast: 'Session archived',
      unarchivedToast: 'Session restored',
      actionFailed: 'Action failed: {message}',
      newSessionPromptTitle: 'New remote session',
      renameDeviceTitle: 'Rename this device',
      removeDeviceTitle: 'Remove paired device',
      removeDeviceDesc: 'Remove {name}? The other machine must pair again.',
      removeConfirmAction: 'Remove',
      untitledSession: 'Untitled',
      remoteSessionNote: 'This is a session on another device; pin/archive/rename apply to this computer only.',
    }

    const ZH = {
      nav: '跨设备',
      title: '设备与接力',
      subtitle: '配对、中转、记忆同步与会话接力；工作区已经融合在左侧列表里。',
      tabWorkspaces: '远程会话',
      tabDevices: '设备与安全',
      tabSync: '同步与接力',
      sessionTab: '会话',
      refresh: '刷新',
      addDevice: '添加设备',
      local: '本机',
      allDevices: '全部设备',
      offline: '离线',
      online: '在线',
      relayOnline: '中转在线',
      relayOffline: '中转离线',
      relayUnset: '未配置中转',
      loading: '加载中…',
      loadingWorkspaces: '正在读取工作区…',
      emptyWorkspaces: '还没有工作区',
      emptyWorkspacesHint: '在本机 DSH 里新建一个工作区，或配对另一台电脑后在这里看到它的项目。',
      emptySessions: '这个工作区还没有会话',
      emptySessionsHint: '在那台电脑上开始一个会话，这里就会显示。',
      selectWorkspace: '选择一个工作区',
      selectWorkspaceHint: '在左侧点一个工作区，查看它的会话。',
      sessionCount: '{n} 个会话',
      files: '文件',
      pullWorkspace: '拉取到本地',
      newSession: '在此新建会话',
      openLocal: '在 DSH 中打开',
      back: '返回',
      send: '发送',
      sending: '发送中…',
      messagePlaceholder: '输入提示词，它会在选中的那台电脑上运行。',
      sessionEmpty: '还没有消息',
      sessionRunning: '运行中',
      sessionIdle: '空闲',
      remoteError: '这台设备当前不可达',
      deviceName: '设备名称',
      rename: '重命名',
      save: '保存',
      saved: '已保存',
      cancel: '取消',
      fingerprint: '设备指纹',
      addresses: '局域网地址',
      port: '互联端口',
      pairedAt: '配对时间',
      lastSeen: '最近在线',
      never: '从未',
      ping: '测速',
      pinging: '测试中…',
      remove: '移除',
      removeConfirm: '移除「{name}」？对方需要重新配对。',
      noPeers: '还没有已配对设备',
      noPeersHint: '在这台电脑生成配对码，到另一台电脑输入即可。',
      pairing: '配对设备',
      pairingHint: '配对是一次性握手。两台电脑各自在本地派生出相同密钥，中转只转发密文。',
      createCode: '在本机显示配对码',
      generate: '生成配对码',
      generating: '生成中…',
      codeLabel: '配对码',
      codeHint: '在另一台电脑输入这串配对码，{time} 后失效。',
      copyInvite: '复制邀请',
      copied: '已复制',
      joinTitle: '输入对方电脑上的配对码',
      joinHint: '两台电脑在同一局域网可留空中转；跨公网时，两边要先填写同一个中转地址。',
      codePlaceholder: '配对码',
      relayPlaceholder: 'https://relay.example.com',
      invitePlaceholder: '可选：局域网直连时粘贴邀请 JSON',
      join: '配对',
      joining: '配对中…',
      relay: '中转',
      relayHint: '传输优先级：P2P（不消耗流量）优先 → Tailscale 组网/公网通道 → 局域网直连 → 最后才回退到这里的自建中转。',
      p2pHint: '优先尝试 P2P：通过 STUN/TURN 建立 WebRTC 数据通道；找不到直连候选时自动回退中转。',
      relayMode: '中转类型',
      relaySelf: '自建',
      relayOperator: '运营商',
      relayToken: '中转密钥',
      relayTokenPlaceholder: '可选共享密钥',
      relaySaved: '中转设置已保存',
      selfRelay: '自建中转（可选备份）',
      selfRelayUrl: '自建中转地址',
      providerConnected: '已连接',
      providerDisconnected: '未连接',
      providerNotLoggedIn: '未登录',
      providerLoggingIn: '等待浏览器确认…',
      providerUnavailable: '客户端未安装',
      providerDevicesOnline: '认证设备',
      providerRouteWarn: '切换后现有隧道将改指设备桥，原目标已备份，可一键恢复。',
      providerConnect: '连接',
      providerStop: '停止连接',
      providerWorking: '处理中…',
      providerLoginPending: '等待浏览器完成登录确认…',
      providerManualUrl: '手动填写服务商通道地址',
      providerManualHint: '如果你已有能访问本机设备桥的公网 HTTPS 地址（其他穿透服务或自建反代），可以填在这里作为补充的“服务商”线路。',
      providerActionDone: '服务商配置已更新',
      providerStopConfirmTitle: '停止服务商连接？',
      providerStopConfirm: '隧道将停止，设备桥在重新连接前不再使用服务商线路。',
      wqCardTitle: 'AI 工作区查询',
      wqExplain: '在任意对话里用提示词告诉 AI 可以去哪些工作区查资料，例如「服务器环境你可以查询 工作区 其他」。AI 调用 workspace_query 后，目标机器会自动在对应工作区下新建一个会话收集资料，整理完成后直接把结果回传给 AI。',
      wqSendGuide: '发送指引到当前会话',
      wqCopyGuide: '复制指引提示词',
      wqSendHint: '把「本机及已连接电脑有哪些工作区可查询」的说明作为一条用户消息发到当前正打开的本机会话，AI 收到后即掌握查询能力。',
      wqCopiedGuide: '已复制工作区指引提示词，可直接粘贴到任意会话',
      wqAvailableList: '当前可查询的工作区（{n}）',
      wqEmptyHint: '请在本机添加工作区，或先配对另一台电脑以查询其工作区。',
      wqCopyOne: '复制提示词',
      wqTestBtn: '试一下',
      wqCopiedOne: '已复制「{name}」的提示词',
      wqFillBelow: '已在下方选中「{name}」，输入问题后即可执行。',
      wqManualTitle: '手动发起一次查询',
      wqManualSub: '无需经过 AI，可直接验证目标工作区的资料收集会话',
      wqManualWsLabel: '目标工作区',
      wqManualQLabel: '要查询的问题',
      wqManualQPlaceholder: '例如：查一下这个工作区里的服务器环境、部署脚本和端口配置',
      wqRunBtn: '立即查询',
      wqQuerying: '正在收集资料…',
      wqQueryingHint: '已在目标工作区新建会话，正在等待该会话收集并整理资料…',
      wqPartial: '超时（返回已收集部分）',
      wqComplete: '已完成',
      wqOpenSession: '查看收集会话',
      enterQueryFirst: '请先填写要查询的问题',
      noCurrentSessionHint: '当前没有正打开的本机会话，请改用「复制指引提示词」粘贴到目标会话。',
      guideSent: '指引提示词已发送到当前会话',
      pairingHintTailscale: '两台电脑只要 Tailscale 都已连接，一边生成配对码、另一边输入即可，不需要填中转地址或粘贴 JSON。',
      tsDetectedDevices: '在 Tailscale 上发现的设备桥',
      tsPeerWaiting: '正在等待配对',
      tsPeerIdle: '设备桥在线（未开配对码）',
      tsPairNow: '一键配对',
      tsPairByCode: '用上方配对码配对',
      tsScanning: '正在扫描 Tailscale…',
      tsScanButton: '重新查找 Tailscale 设备',
      tsOwnerReadyHint: '让对方电脑打开「跨设备 → 添加设备 → 输入对方电脑上的配对码」输入这串码即可。两边都连着 Tailscale 时无需填写中转地址。',
      tsNeedCodeHint: '请先输入在「{name}」上生成的配对码再点配对（或直接到那台电脑上点「在本机显示配对码」生成）。',
      joinTsHint: '填入对方电脑显示的配对码后点「配对」，插件会自动在 Tailscale 内网查找持有该配对码的电脑并直连。',
      tsAdvancedPairOptions: '高级选项：中转地址 / 邀请 JSON（跨网无 Tailscale 时可选）',
      optionalLabel: '可选',
      tsNodeNoBridgeHint: '— Tailscale 在线，但探测不到设备桥端口（对端未启用插件，或 Windows 防火墙拦截）',
      tsCopyFirewallCmd: '复制放行命令',
      tsManualIpPlaceholder: '手动填写对方 Tailscale IP，如 100.115.90.127',
      tsCheckThisIp: '检测此 IP',
      tsNoNodesSeen: '未在当前 Tailscale 网络发现其他在线节点（请确认本机 Tailscale 已连接并登录同一账号）。',
      connDirect: '直连',
      connTunnel: '隧道',
      connRelay: '中转',
      connDescP2P: 'WebRTC P2P 点对点加密直连 · 不经中转，不占隧道流量',
      connDescTailscale: '通过 Tailscale 组网直连（WireGuard 虚拟内网）',
      connDescDirect: '局域网 / IP 直连通道',
      connDescTunnel: '通过服务商隧道通道连接',
      connDescRelay: '通过中转服务器转发连接',
      reconnectingPeer: '正在连接该电脑…',
      closeRemoteView: '收起',
      workspacePathLabel: '工作目录',
      remoteThinking: '对方电脑正在处理中…',
      remoteComposerPlaceholder: '发送消息到这个远端会话…',
      remoteSentTo: '运行于',
      queryDone: '已从「{name}」收集到资料',
      callsSection: '调用对方',
      callMethodWorkspaceQuery: '工作区查询',
      callMethodWorkspacesList: '工作区列表',
      callMethodWorkspacesRename: '重命名工作区',
      callMethodSessionsEvents: '读取对话',
      callMethodSessionsPrompt: '发送消息',
      callMethodSessionsCreate: '新建会话',
      callMethodSessionsState: '会话状态',
      callMethodSessionsRename: '重命名会话',
      callMethodSessionsArchive: '归档会话',
      callMethodSessionsUnarchive: '取消归档',
      callMethodSessionsPin: '置顶会话',
      callMethodSessionsFork: '分叉会话',
      callMethodSessionsRead: '标为已读',
      callMethodFilesList: '文件列表',
      callMethodFilesRead: '读取文件',
      callMethodMemorySync: '同步记忆',
      callMethodPing: 'Ping',
      callMethodDeviceInfo: '设备信息',
      providerCardTitle: '服务商与传输',
      provTabAuto: '自动',
      provTabAutoSub: 'P2P 优先 · 自动兜底',
      provTabRelay: '自建中转',
      provTabRelayConfigured: '已配置',
      provTabRelayEmpty: '未配置',
      providerNotInstalledShort: '未安装',
      providerStopped: '未连接',
      p2pActiveCount: '{n} 个 P2P 已连',
      p2pStandby: 'P2P 就绪',
      provActiveLabel: '当前策略：',
      provPathLabel: '传输优先级',
      transportStep_p2p: 'P2P 直连（不占流量）',
      transportStep_provider: '服务商通道',
      transportStep_lan: '局域网直连',
      transportStep_relay: '自建中转',
      providerSwitched: '已切换为「{name}」',
      provManageBtn: '管理 →',
      provAutoExplain: '自动模式下始终优先走 P2P（不占流量）；当 Tailscale 连接后，会自动把它的组网/Funnel 地址共享给已配对设备用于信令与兜底。点上方分段或卡片上的「管理」可单独配置。',
      tsNotInstalledSub: '本机未安装 Tailscale 客户端',
      tsInstallHint: 'Tailscale 客户端尚未安装。安装并登录一次（免费），之后就能在这里一键连接，把多台电脑组成同一虚拟内网。',
      tsDownloadBtn: '下载 Tailscale',
      providerRefreshBtn: '刷新状态',
      tsIpv4Label: '组网 IPv4',
      tsTailnetLabel: '所属网络',
      tsPeersLabel: '节点在线数',
      tsDirectAddrLabel: '设备桥直连地址',
      tsModeLabel: '接入方式',
      tsModeDirect: '组网直连（推荐）',
      tsModeFunnel: '公网 Funnel 域名',
      tsDirectReady: '就绪 · 已纳入互联地址',
      tsPendingStart: '连接后自动加入互联地址',
      tsDirectShortOk: '直连已就绪',
      tsAutoIdleHint: '未连接；启动 Tailscale 后自动加入',
      tsModeDirectHint: '同一 Tailnet 内的多台电脑通过 100.x.x.x 内网地址走 WireGuard 加密直连，没有带宽与流量限制，也不依赖公网穿透。',
      tsModeFunnelHint: '通过 Tailscale Funnel 生成固定的公网 https://...ts.net 地址转发到本机设备桥，对方电脑无需安装 Tailscale 也能连。',
      tsFunnelTitle: 'Tailscale Funnel',
      tsFunnelOn: '已开启',
      tsFunnelOff: '未开启',
      tsEnableFunnel: '开启 Funnel',
      tsDisableFunnel: '关闭 Funnel',
      tsOpenAclConsole: '后台设置',
      tsFunnelHelp: '首次使用需在 Tailscale 管理后台的 ACL 中为账号开启 funnel 节点属性（nodeAttrs）。若点击开启报错，点右侧「后台设置」添加 nodeAttrs.funnel 后再试一次。',
      tsAuthKeyPlaceholder: 'Auth Key（可选；留空将打开浏览器登录）',
      tsAuthPendingHint: '已在浏览器打开 Tailscale 授权页（或正在后台等待登录确认），请在浏览器中批准这台机器完成登录。',
      tsStopConfirmTitle: '断开 Tailscale？',
      tsStopConfirm: '将执行 tailscale down 暂停本机组网，直到再次连接。',
      tsLoginBtn: '浏览器登录',
      tsOpenAuthLink: '打开登录链接',
      tsOpenAdmin: '管理后台',
      provUseRelayBtn: '启用自建中转',
      provRelayActive: '当前使用中',
      security: '安全模型',
      securityBody: '每对设备用 X25519 派生共享密钥，再用每对独立的 AES-256-GCM 密钥通信。中转只能看到设备 id、帧大小和时间戳。跨不可信网络配对时，请通过其他渠道核对设备指纹。',
      memory: '记忆',
      memoryAvailable: '已检测到 dsh-engram',
      memoryMissing: '未检测到 dsh-engram。启用记忆插件后才能同步记忆。',
      memoryScopes: '同步范围',
      scopeUser: '用户',
      scopeShared: '共享',
      pullMemory: '从对方拉到本机',
      pushMemory: '从本机推到对方',
      syncing: '同步中…',
      syncDone: '同步完成',
      syncFailed: '同步失败',
      selectPeer: '选择设备',
      filesTitle: '工作区文件',
      filesHint: '把远端工作区复制到本机镜像目录 $DSH_HOME/device-bridge/mirrors。远端只读。',
      pull: '拉取工作区',
      pulling: '拉取中…',
      pullDone: '已拉取 {files} 个文件（{bytes}）到 {path}',
      handoff: '会话接力',
      handoffHint: '把本机会话的近期上下文带到另一台电脑的新会话里（蜂巢式「让另一台电脑接手」）。',
      sourceSession: '本机会话',
      targetWorkspace: '目标工作区',
      instruction: '补充指示',
      instructionPlaceholder: '可选：希望另一台电脑接下来做什么？',
      handoffButton: '接力',
      handingOff: '接力中…',
      handoffDone: '已在对方创建会话 {id}',
      pickSession: '选择本机会话',
      pickWorkspace: '选择工作区',
      noSelection: '未选择',
      pairingWait: '等待另一台电脑加入…',
      paired: '已与「{name}」配对',
      statusError: '无法读取桥接状态',
      retry: '重试',
      unknown: '未知',
      bytes: 'B',
      kb: 'KB',
      mb: 'MB',
      sessionPicker: '最近会话',
      workspaceSection: '工作区',
      search: '搜索',
      searchPlaceholder: '搜索工作区或会话',
      addWorkspace: '添加工作区',
      noMatches: '没有匹配项',
      justNow: '刚刚',
      minutesAgo: '{n}分钟',
      hoursAgo: '{n}小时',
      daysAgo: '{n}天',
      ungrouped: '未分组',
      sessionsExpand: '展开其余 {n} 个会话',
      sessionsCollapse: '收起',
      sessionsEmpty: '暂无会话',
      pinnedSection: '置顶',
      favorites: '收藏',
      favorite: '收藏',
      unfavorite: '取消收藏',
      pin: '置顶',
      unpin: '取消置顶',
      archive: '归档',
      unarchive: '取消归档',
      rename: '重命名',
      fork: '派生新会话',
      markRead: '标记为已读',
      markUnread: '标记为未读',
      copyId: '复制会话 ID',
      viewOptions: '显示选项',
      groupBy: '分组方式',
      groupByDevice: '按设备分组',
      groupByFlat: '单列表',
      showArchived: '显示已归档',
      archivedOnly: '仅看已归档',
      filterPinned: '仅看置顶',
      filterRunning: '仅看进行中',
      filterAll: '全部会话',
      filterBy: '筛选会话',
      hideArchived: '隐藏已归档',
      archiveAllSessions: '归档所有会话',
      copyPath: '复制目录路径',
      confirm: '确认',
      statusRunning: '进行中',
      statusWaitingApproval: '等待审批',
      statusPlanReview: '计划待审',
      statusWaitingAnswer: '等待回答',
      statusUnread: '未读',
      statusFailed: '执行失败',
      sessionMenu: '会话操作',
      workspaceMenu: '工作区操作',
      actions: '操作',
      more: '更多',
      close: '关闭',
      save: '保存',
      fieldSessionName: '会话名称',
      fieldWorkspaceName: '工作区名称',
      fieldPrompt: '首条消息',
      renameSessionTitle: '重命名会话',
      renameWorkspaceTitle: '重命名工作区',
      deleteWorkspaceTitle: '移除工作区',
      deleteWorkspaceDesc: '将「{name}」从工作区列表移除。会话日志仍会保留。',
      delete: '移除',
      deletePending: '正在移除工作区…',
      archiveConfirmTitle: '停止并归档该会话？',
      archiveConfirmDesc: '「{title}」还有正在运行的工作。归档会先停止这些工作；之后可通过「显示已归档」恢复。',
      archiveConfirmAction: '停止并归档',
      archivePending: '正在归档…',
      archivedToast: '会话已归档',
      unarchivedToast: '已恢复会话',
      actionFailed: '操作失败：{message}',
      newSessionPromptTitle: '新建远程会话',
      renameDeviceTitle: '重命名本机设备',
      removeDeviceTitle: '移除已配对设备',
      removeDeviceDesc: '确定移除「{name}」吗？另一台电脑需要重新配对才能再次连接。',
      removeConfirmAction: '移除',
      untitledSession: '未命名会话',
      remoteSessionNote: '这是另一台电脑上的会话；置顶、收藏与归档仅保存在本机。',
    }

    const T = {
      base: 'var(--dsw-alias-bg-base, #fff)',
      layer1: 'var(--dsw-alias-bg-layer-1, #f7f8fa)',
      layer2: 'var(--dsw-alias-bg-layer-2, #eef1f5)',
      overlay: 'var(--dsw-alias-bg-overlay, #fff)',
      border: 'var(--dsw-alias-border-l1, #d8dee6)',
      borderStrong: 'var(--dsw-alias-border-l2, #b9c3cf)',
      text: 'var(--dsw-alias-label-primary, #1f2328)',
      sub: 'var(--dsw-alias-label-secondary, #5b6573)',
      brand: 'var(--dsw-alias-brand-primary, #2f6fed)',
      ok: 'var(--dsw-alias-state-success-primary, #1a7f37)',
      warn: 'var(--dsw-alias-state-warn-primary, #9a6700)',
      err: 'var(--dsw-alias-state-error-primary, #cf222e)',
      idle: 'var(--dsw-alias-state-idle-primary, #8b949e)',
    }

    const S = {
      root: {
        height: '100%',
        overflow: 'auto',
        background: T.base,
        color: T.text,
        padding: '24px 28px 40px',
        boxSizing: 'border-box',
        fontFamily: 'var(--dsw-font-sans, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif)',
        fontSize: 13,
        lineHeight: 1.55,
      },
      inner: { maxWidth: 1180, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 20 },
      header: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' },
      h1: { margin: 0, fontSize: 20, lineHeight: 1.3, fontWeight: 650 },
      subtitle: { margin: '6px 0 0', color: T.sub, fontSize: 12.5 },
      row: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
      tabs: { display: 'flex', gap: 4, borderBottom: `1px solid ${T.border}`, paddingBottom: 0 },
      tab: {},
      tabOn: {},
      card: { background: T.layer1, border: `1px solid ${T.border}`, borderRadius: 8, padding: 16 },
      cardTight: { background: T.layer1, border: `1px solid ${T.border}`, borderRadius: 8, padding: 12 },
      sectionTitle: { margin: 0, fontSize: 13.5, fontWeight: 650 },
      hint: { margin: '4px 0 0', color: T.sub, fontSize: 12 },
      small: { color: T.sub, fontSize: 11.5 },
      btn: {
        appearance: 'none', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 5,
        height: 30, padding: '0 11px', borderRadius: 6, border: `1px solid ${T.border}`,
        background: T.base, color: T.text, fontSize: 12, cursor: 'pointer', whiteSpace: 'nowrap',
      },
      btnPrimary: {
        appearance: 'none', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 5,
        height: 30, padding: '0 13px', borderRadius: 6, border: `1px solid ${T.brand}`,
        background: T.brand, color: T.base, fontSize: 12, fontWeight: 600, cursor: 'pointer', whiteSpace: 'nowrap',
      },
      btnDanger: {
        appearance: 'none', display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        height: 28, padding: '0 9px', borderRadius: 6, border: `1px solid ${T.border}`,
        background: T.base, color: T.err, fontSize: 12, cursor: 'pointer',
      },
      btnSmall: { height: 26, padding: '0 8px', fontSize: 11.5 },
      disabled: { opacity: 0.45, cursor: 'not-allowed' },
      input: {
        width: '100%', boxSizing: 'border-box', height: 32, padding: '0 10px', borderRadius: 6,
        border: `1px solid ${T.border}`, background: T.base, color: T.text, fontSize: 12.5, outline: 'none',
      },
      textarea: {
        width: '100%', boxSizing: 'border-box', minHeight: 76, padding: '9px 10px', borderRadius: 6,
        border: `1px solid ${T.border}`, background: T.base, color: T.text, fontSize: 12.5,
        outline: 'none', resize: 'vertical', fontFamily: 'inherit', lineHeight: 1.55,
      },
      pill: {
        display: 'inline-flex', alignItems: 'center', gap: 5, height: 24, padding: '0 8px',
        borderRadius: 999, border: `1px solid ${T.border}`, background: T.layer1,
        color: T.sub, fontSize: 11.5, whiteSpace: 'nowrap',
      },
      dot: { width: 7, height: 7, borderRadius: 999, background: T.ok, flex: '0 0 auto' },
      layout: { display: 'grid', gridTemplateColumns: '280px minmax(0, 1fr)', gap: 16, alignItems: 'start' },
      list: { display: 'flex', flexDirection: 'column', gap: 6 },
      deviceBlock: { border: `1px solid ${T.border}`, borderRadius: 8, background: T.base, overflow: 'hidden' },
      deviceHead: {
        display: 'flex', alignItems: 'center', gap: 8, padding: '9px 10px', cursor: 'pointer',
        background: T.layer1, borderBottom: `1px solid ${T.border}`,
      },
      deviceName: { fontWeight: 600, fontSize: 12.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
      workspaceRow: {
        display: 'flex', alignItems: 'center', gap: 8, padding: '7px 10px', cursor: 'pointer',
        borderTop: `1px solid ${T.border}`, background: T.base,
      },
      workspaceRowOn: { background: T.layer2, boxShadow: `inset 2px 0 0 ${T.brand}` },
      workspaceTitle: { fontSize: 12.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
      sessionRow: {
        display: 'flex', alignItems: 'center', gap: 8, padding: '7px 10px', cursor: 'pointer',
        borderTop: `1px solid ${T.border}`,
      },
      sessionTitle: { flex: 1, fontSize: 12.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
      detail: { display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 },
      detailHead: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' },
      path: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 11, color: T.sub, wordBreak: 'break-all' },
      messages: {
        display: 'flex', flexDirection: 'column', gap: 10, maxHeight: '48vh', overflow: 'auto',
        padding: '4px 2px', borderTop: `1px solid ${T.border}`, borderBottom: `1px solid ${T.border}`,
      },
      bubble: { maxWidth: '86%', padding: '8px 10px', borderRadius: 8, fontSize: 12.5, whiteSpace: 'pre-wrap', wordBreak: 'break-word' },
      bubbleUser: { alignSelf: 'flex-end', background: T.brand, color: T.base, borderBottomRightRadius: 2 },
      bubbleAssistant: { alignSelf: 'flex-start', background: T.layer2, color: T.text, borderBottomLeftRadius: 2 },
      bubbleRole: { fontSize: 10.5, opacity: 0.75, marginBottom: 3 },
      modalBackdrop: {
        position: 'fixed', inset: 0, background: 'rgba(15, 20, 28, .42)', display: 'flex',
        alignItems: 'center', justifyContent: 'center', padding: 20, zIndex: 1000,
      },
      modal: {
        width: 'min(560px, 100%)', maxHeight: '86vh', overflow: 'auto', background: T.layer1,
        border: `1px solid ${T.borderStrong}`, borderRadius: 10, padding: 20, boxShadow: '0 16px 48px rgba(0,0,0,.22)',
      },
      modalHead: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, marginBottom: 14 },
      field: { display: 'flex', flexDirection: 'column', gap: 5, marginBottom: 12 },
      label: { fontSize: 12, fontWeight: 600 },
      code: {
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 30, letterSpacing: 6,
        fontWeight: 700, textAlign: 'center', padding: '16px 10px', background: T.layer1,
        borderRadius: 8, border: `1px dashed ${T.borderStrong}`,
      },
      error: { color: T.err, fontSize: 12, background: 'rgba(207,34,46,.06)', border: `1px solid rgba(207,34,46,.25)`, borderRadius: 6, padding: '8px 10px' },
      okBox: { color: T.ok, fontSize: 12, background: 'rgba(26,127,55,.06)', border: `1px solid rgba(26,127,55,.25)`, borderRadius: 6, padding: '8px 10px' },
      grid2: { display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 12 },
      mono: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 11, color: T.sub },
      empty: { padding: '28px 16px', textAlign: 'center', border: `1px dashed ${T.borderStrong}`, borderRadius: 8, background: T.layer1 },
      emptyTitle: { fontSize: 13, fontWeight: 600, margin: 0 },
      emptyHint: { fontSize: 12, color: T.sub, margin: '6px 0 0' },
      table: { width: '100%', borderCollapse: 'collapse', fontSize: 12 },
      th: { textAlign: 'left', padding: '7px 8px', color: T.sub, fontWeight: 550, borderBottom: `1px solid ${T.border}` },
      td: { padding: '9px 8px', borderBottom: `1px solid ${T.border}`, verticalAlign: 'middle' },
      rowHover: { background: T.layer2 },
    }

    function createTranslator(locale) {
      const dict = /^zh/i.test(locale) ? ZH : EN
      return (key, params) => {
        const text = dict[key] ?? EN[key] ?? key
        if (params === undefined) return text
        return text.replace(/\{(\w+)\}/g, (whole, name) => (params[name] === undefined ? whole : String(params[name])))
      }
    }

    function endpoint(path) {
      try {
        return new URL(`plugins/${PKG}/api/${path}`, document.baseURI).toString()
      } catch {
        return `/plugins/${PKG}/api/${path}`
      }
    }

    async function api(path, body, timeoutMs = 25_000) {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      let response
      try {
        response = await fetch(endpoint(path), {
          method: body === undefined ? 'GET' : 'POST',
          headers: body === undefined ? {} : { 'content-type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body),
          credentials: 'same-origin',
          signal: controller.signal,
        })
      } catch (error) {
        if (controller.signal.aborted) {
          const timeout = new Error('请求超时，请稍后重试')
          timeout.code = 'client/timeout'
          timeout.name = 'TimeoutError'
          throw timeout
        }
        throw error
      } finally {
        clearTimeout(timer)
      }
      let data = null
      try {
        data = await response.json()
      } catch {
        data = null
      }
      if (!response.ok || (data !== null && data.ok === false)) {
        const failure = new Error(data?.error ?? `HTTP ${response.status}`)
        failure.code = data?.code
        failure.activity = data?.activity
        throw failure
      }
      return data
    }

    // ---------------------------------------------------------------------
    // Session panel 「调用对方」 activity
    //
    // While this session's agent calls another paired computer (workspace_query,
    // device_* tools …) the host records the call in `bridge.callLog` and the page
    // polls `GET calls`; we surface those records as a Session panel section on
    // the right, so the reader can see at a glance that another computer was
    // asked something (and whether it is still working).
    // ---------------------------------------------------------------------
    const CALL_ACTIVITY_ID = 'device-bridge-calls'
    const callActivityStore = {
      records: [],
      version: 0,
      listeners: new Set(),
      timer: null,
      loading: false,
      lastJson: '',
      async refresh() {
        if (this.loading) return
        this.loading = true
        try {
          const data = await api('calls', undefined, 8000)
          const records = Array.isArray(data?.calls) ? data.calls : []
          const json = JSON.stringify(records)
          if (json === this.lastJson) return
          this.lastJson = json
          this.records = records
          this.version += 1
          for (const listener of [...this.listeners]) {
            try { listener() } catch { /* a stale subscriber must not break the poll */ }
          }
        } catch {
          /* keep the last known list; the host may be mid-reload */
        } finally {
          this.loading = false
        }
      },
      subscribe(listener) {
        this.listeners.add(listener)
        if (this.timer === null) {
          void this.refresh()
          this.timer = setInterval(() => void this.refresh(), 1200)
        }
        return () => {
          this.listeners.delete(listener)
          if (this.listeners.size === 0 && this.timer !== null) {
            clearInterval(this.timer)
            this.timer = null
          }
        }
      },
    }

    const CALL_METHOD_KEYS = {
      'workspace.query': 'callMethodWorkspaceQuery',
      'workspaces.list': 'callMethodWorkspacesList',
      'workspaces.rename': 'callMethodWorkspacesRename',
      'sessions.events': 'callMethodSessionsEvents',
      'sessions.prompt': 'callMethodSessionsPrompt',
      'sessions.create': 'callMethodSessionsCreate',
      'sessions.state': 'callMethodSessionsState',
      'sessions.rename': 'callMethodSessionsRename',
      'sessions.archive': 'callMethodSessionsArchive',
      'sessions.unarchive': 'callMethodSessionsUnarchive',
      'sessions.pin': 'callMethodSessionsPin',
      'sessions.fork': 'callMethodSessionsFork',
      'sessions.read': 'callMethodSessionsRead',
      'files.list': 'callMethodFilesList',
      'files.read': 'callMethodFilesRead',
      'files.chunk': 'callMethodFilesRead',
      'memory.pull': 'callMethodMemorySync',
      'memory.push': 'callMethodMemorySync',
      'ping': 'callMethodPing',
      'device.info': 'callMethodDeviceInfo',
    }

    const callActivitySnapshots = new Map() // sessionId -> { version, localeRevision, items }

    /** Build the stable activity-item snapshot for one Session (identity-stable until inputs change). */
    function callActivityItems(sessionId, t) {
      const localeRevision = pluginCtx?.locale?.getSnapshot?.()?.revision ?? 0
      const cached = callActivitySnapshots.get(sessionId)
      if (cached !== undefined && cached.version === callActivityStore.version && cached.localeRevision === localeRevision) {
        return cached.items
      }
      const items = callActivityStore.records
        .filter((record) => record.sessionId === sessionId)
        .slice(0, 8)
        .map((record) => {
          const key = CALL_METHOD_KEYS[record.method]
          const label = key === undefined ? String(record.method ?? '') : t(key)
          const text = record.peerName ? `${record.peerName} · ${label}` : label
          const running = record.status === 'running'
          const description = []
          if (record.method !== label) description.push(record.method)
          if (record.transport) description.push(record.transport)
          if (record.error) description.push(record.error)
          return {
            id: record.id,
            status: running ? 'running' : (record.status === 'failed' ? 'failed' : 'done'),
            text,
            time: running ? record.startedAt : (record.endedAt ?? record.startedAt),
            details: {
              title: text,
              ...(description.length > 0 ? { description } : {}),
            },
          }
        })
      callActivitySnapshots.set(sessionId, { version: callActivityStore.version, localeRevision, items })
      return items
    }

    function fmtBytes(value) {
      const number = Number(value) || 0
      if (number < 1024) return `${number} B`
      if (number < 1024 * 1024) return `${(number / 1024).toFixed(1)} KB`
      return `${(number / 1024 / 1024).toFixed(1)} MB`
    }

    function fmtTime(value, t) {
      if (value === undefined || value === null || Number(value) <= 0) return t('never')
      try {
        return new Date(Number(value)).toLocaleString()
      } catch {
        return t('never')
      }
    }

    function Btn({ children, onClick, variant = 'default', disabled = false, title, style, type = 'button' }) {
      const base = variant === 'primary' ? S.btnPrimary : variant === 'danger' ? S.btnDanger : S.btn
      return h('button', {
        type,
        onClick,
        disabled,
        title,
        'aria-disabled': disabled || undefined,
        style: { ...base, ...(disabled ? S.disabled : {}), ...(style ?? {}) },
      }, children)
    }

    function StatusPill({ ok, text, warn = false }) {
      return h('span', { style: S.pill },
        h('span', { style: { ...S.dot, background: ok ? T.ok : warn ? T.warn : T.idle } }),
        text,
      )
    }

    function Modal({ title, subtitle, onClose, children, wide = false }) {
      const ref = useRef(null)
      useEffect(() => {
        const onKey = (event) => {
          if (event.key === 'Escape') onClose()
        }
        document.addEventListener('keydown', onKey)
        const first = ref.current?.querySelector('input, textarea, button')
        first?.focus?.()
        return () => document.removeEventListener('keydown', onKey)
      }, [onClose])
      return h('div', {
        style: S.modalBackdrop,
        role: 'presentation',
        onMouseDown: (event) => {
          if (event.target === event.currentTarget) onClose()
        },
      }, h('div', {
        ref,
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': title,
        style: { ...S.modal, ...(wide ? { width: 'min(720px, 100%)' } : {}) },
      }, h('div', { style: S.modalHead },
        h('div', null,
          h('h2', { style: S.sectionTitle }, title),
          subtitle === undefined ? null : h('p', { style: S.hint }, subtitle),
        ),
        h(Btn, { onClick: onClose, style: S.btnSmall, title: 'Close' }, '✕'),
      ), children))
    }

    function Empty({ title, hint, action }) {
      return h('div', { style: S.empty },
        h('p', { style: S.emptyTitle }, title),
        hint === undefined ? null : h('p', { style: S.emptyHint }, hint),
        action === undefined ? null : h('div', { style: { marginTop: 12 } }, action),
      )
    }

    /**
     * Preferred modal surface. Uses the Host's own Modal + Button primitives
     * (portal, focus trap, Escape handling, theme tokens) when available, and
     * degrades to our lightweight modal only if the module table lacks them.
     */
    function BridgeModal({ title, description, onClose, closeLabel = '关闭', footer, children, tone }) {
      if (uiPrimitives?.Modal && uiPrimitives?.Button) {
        const { Modal: HostModal, Button: HostButton } = uiPrimitives
        return h(HostModal, {
          open: true,
          onClose,
          title,
          closeLabel,
          description,
          tone,
          footer: footer === undefined ? undefined : footer.map((item, index) => {
            const isDanger = item.variant === 'danger'
            return h(HostButton, {
              key: `${item.label}-${index}`,
              variant: item.variant === 'danger' ? 'outline' : (item.variant ?? (item.primary ? 'primary' : 'outline')),
              size: 'sm',
              disabled: item.disabled === true,
              onClick: item.onClick,
              style: isDanger ? { color: 'var(--dsw-alias-state-error-primary, #cf222e)' } : undefined,
            }, item.label)
          }),
        }, children)
      }
      return h(Modal, { title, subtitle: description, onClose }, children,
        footer === undefined ? null : h('div', { style: { ...S.row, justifyContent: 'flex-end', marginTop: 16 } },
          footer.map((item, index) => h(Btn, {
            key: `${item.label}-${index}`,
            variant: item.primary ? 'primary' : item.variant === 'danger' ? 'danger' : 'default',
            disabled: item.disabled === true,
            onClick: item.onClick,
          }, item.label)),
        ))
    }

    /**
     * One form dialog handles rename-session, rename-workspace, new-remote-session,
     * and rename-device prompts so window.prompt() never blocks the browser.
     */
    function PromptDialog({ request, onClose, t, onSubmit }) {
      const [draft, setDraft] = useState(request.value ?? '')
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')
      const composingRef = useRef(false)
      const trimmed = draft.trim()
      const blocked = busy || (request.allowEmpty !== true && trimmed === '')
      const submit = useCallback(async () => {
        if (blocked) return
        setBusy(true)
        setError('')
        try {
          await onSubmit(request, request.multiline ? draft : trimmed)
          onClose()
        } catch (failure) {
          setError(String(failure?.message ?? failure))
          setBusy(false)
        }
      }, [blocked, onClose, onSubmit, request])
      return h(BridgeModal, {
        title: request.title,
        description: request.description,
        onClose: () => { if (!busy) onClose() },
        closeLabel: t('close'),
        footer: [
          { label: t('cancel'), disabled: busy, onClick: () => onClose() },
          { label: request.confirmLabel ?? t('save'), primary: true, disabled: blocked, onClick: () => void submit() },
        ],
      },
      request.multiline
        ? h('textarea', {
            className: 'dsb-dialog-area',
            value: draft,
            'data-modal-autofocus': true,
            placeholder: request.placeholder ?? '',
            'aria-label': request.fieldLabel ?? request.title,
            disabled: busy,
            onChange: (event) => { setDraft(event.target.value); setError('') },
            onKeyDown: (event) => {
              if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && !composingRef.current) {
                event.preventDefault()
                void submit()
              }
            },
          })
        : h('input', {
            className: 'dsb-dialog-input',
            value: draft,
            'data-modal-autofocus': true,
            placeholder: request.placeholder ?? '',
            'aria-label': request.fieldLabel ?? request.title,
            disabled: busy,
            onFocus: (event) => event.target.select?.(),
            onChange: (event) => { setDraft(event.target.value); setError('') },
            onCompositionStart: () => { composingRef.current = true },
            onCompositionEnd: () => { composingRef.current = false },
            onKeyDown: (event) => {
              if (event.key === 'Enter' && !composingRef.current) {
                event.preventDefault()
                void submit()
              }
            },
          }),
      error === '' ? null : h('div', { className: 'dsb-dialog-error', role: 'alert' }, error),
      )
    }

    function ConfirmDialog({ request, onClose, t }) {
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')
      const run = async () => {
        if (busy) return
        setBusy(true)
        setError('')
        try {
          await request.run()
          onClose()
        } catch (failure) {
          setError(String(failure?.message ?? failure))
          setBusy(false)
        }
      }
      return h(BridgeModal, {
        title: request.title,
        description: request.description,
        tone: request.tone,
        onClose: () => { if (!busy) onClose() },
        closeLabel: t('close'),
        footer: [
          { label: t('cancel'), disabled: busy, onClick: () => onClose() },
          { label: request.confirmLabel ?? t('confirm'), primary: !request.danger, variant: request.danger ? 'danger' : 'outline', disabled: busy, onClick: () => void run() },
        ],
      },
      request.children ?? null,
      busy && request.pendingText ? h('div', { className: 'dsb-dialog-status', role: 'status' }, request.pendingText) : null,
      error === '' ? null : h('div', { className: 'dsb-dialog-error', role: 'alert' }, error),
      )
    }

    function Icon({ size = 20, active = false }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 36 36', 'aria-hidden': true,
        style: { display: 'block' },
      },
      h('g', {
        fill: 'none', stroke: active ? T.brand : T.text, strokeWidth: 2.1,
        strokeLinecap: 'round', strokeLinejoin: 'round',
      },
      h('rect', { x: 4.5, y: 7, width: 10, height: 8, rx: 2 }),
      h('rect', { x: 21.5, y: 21, width: 10, height: 8, rx: 2 }),
      h('path', { d: 'M14.5 11h3.2a3 3 0 0 1 3 3v7' }),
      h('path', { d: 'M21 17.5 23.5 20l2.5-2.5' }),
      ),
      h('circle', { cx: 9.5, cy: 29.5, r: 2.1, fill: active ? T.brand : T.text }),
      h('circle', { cx: 26.5, cy: 7, r: 2.1, fill: active ? T.brand : T.text }),
      )
    }

    function relativeTime(value, t) {
      if (value === undefined || value === null || Number(value) <= 0) return ''
      const diff = Math.max(0, Date.now() - Number(value))
      if (diff < 60_000) return t('justNow')
      if (diff < 3_600_000) return t('minutesAgo', { n: Math.floor(diff / 60_000) })
      if (diff < 86_400_000) return t('hoursAgo', { n: Math.floor(diff / 3_600_000) })
      if (diff < 7 * 86_400_000) return t('daysAgo', { n: Math.floor(diff / 86_400_000) })
      try {
        return new Date(Number(value)).toLocaleDateString()
      } catch {
        return ''
      }
    }

    function PlatformGlyph({ platform, size = 15 }) {
      const p = String(platform ?? '').toLowerCase()
      if (p.includes('darwin') || p.includes('mac')) {
        // Clean Apple logo silhouette (solid vector, crisp at 15px)
        return h('svg', { width: size, height: size, viewBox: '0 0 24 24', 'aria-hidden': true, style: { display: 'block' } },
          h('path', {
            d: 'M17.05 12.54c-.03-2.9 2.37-4.29 2.48-4.36-1.35-1.98-3.46-2.25-4.2-2.28-1.79-.18-3.49 1.05-4.4 1.05-.91 0-2.31-1.03-3.8-1-1.95.03-3.75 1.14-4.76 2.88-2.03 3.52-.52 8.74 1.46 11.6.97 1.4 2.12 2.97 3.64 2.92 1.46-.06 2.01-.94 3.77-.94 1.76 0 2.26.94 3.8.91 1.57-.03 2.56-1.43 3.52-2.83 1.11-1.62 1.57-3.19 1.6-3.27-.04-.02-3.09-1.19-3.12-4.68zM14.14 4.26c.8-.97 1.35-2.32 1.2-3.66-1.16.05-2.57.77-3.4 1.75-.75.86-1.4 2.24-1.23 3.56 1.3.1 2.62-.66 3.43-1.65z',
            fill: 'currentColor',
          }),
        )
      }
      if (p.includes('win')) {
        // Windows four-pane logo (clean 4 squares with thin gap like reference)
        return h('svg', { width: size, height: size, viewBox: '0 0 24 24', 'aria-hidden': true, style: { display: 'block' } },
          h('path', { d: 'M3 5.4l7.8-1.05v7.4H3zM11.9 4.2L21 3v8.7h-9.1zM3 12.85h7.8v7.3L3 19.2zM11.9 12.85H21V21l-9.1-1.2z', fill: 'currentColor' }),
        )
      }
      if (p.includes('linux') || p.includes('unix')) {
        // Linux terminal / distro mark
        return h('svg', { width: size, height: size, viewBox: '0 0 24 24', 'aria-hidden': true, style: { display: 'block' } },
          h('rect', { x: 2.5, y: 4, width: 19, height: 16, rx: 3, fill: 'none', stroke: 'currentColor', strokeWidth: 1.6 }),
          h('path', { d: 'M7 9l3.5 3L7 15 M12.5 15h4', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' }),
        )
      }
      return h(DeviceGlyph, { size })
    }

    function ConnectionBadge({ mode, latencyMs, online, t }) {
      const isOn = online !== false && mode !== 'offline'
      // Visual mapping for connection channel
      const meta = {
        p2p: { label: 'P2P', color: '#16a34a', bg: 'rgba(22,163,74,.10)', desc: t('connDescP2P') },
        tailscale: { label: 'Tailscale', color: '#0d9488', bg: 'rgba(13,148,136,.10)', desc: t('connDescTailscale') },
        direct: { label: t('connDirect'), color: '#2563eb', bg: 'rgba(37,99,235,.10)', desc: t('connDescDirect') },
        tunnel: { label: t('connTunnel'), color: '#7c3aed', bg: 'rgba(124,58,237,.10)', desc: t('connDescTunnel') },
        relay: { label: t('connRelay'), color: '#d97706', bg: 'rgba(217,119,6,.12)', desc: t('connDescRelay') },
      }[mode] ?? { label: t('connDirect'), color: '#8b949e', bg: 'transparent', desc: t('connDescDirect') }

      const tone = !isOn ? { label: t('offline'), color: '#8b949e', bg: 'transparent' } : meta
      const showLatency = isOn && typeof latencyMs === 'number' && Number.isFinite(latencyMs)
      const title = isOn
        ? `${tone.desc}${showLatency ? ` · ${Math.round(latencyMs)} ms` : ''}`
        : t('offline')

      // Compact badge designed to sit right NEXT to the computer name (e.g. "GoodLuck P2P").
      // For P2P show clean uppercase 'P2P' badge; Tailscale shows 'Tailscale', etc.
      return h('span', {
        title,
        'aria-label': title,
        style: {
          display: 'inline-flex', alignItems: 'center', flex: '0 0 auto', height: 16, padding: '0 5px',
          borderRadius: 4, fontSize: 10, fontWeight: 600, letterSpacing: '.3px', lineHeight: '16px',
          color: tone.color,
          background: isOn ? tone.bg : 'var(--dsw-alias-bg-layer-2,rgba(128,128,128,.12))',
          whiteSpace: 'nowrap',
        },
      }, mode === 'p2p' ? 'P2P' : tone.label)
    }

    function DeviceGlyph({ size = 15 }) {
      return h('svg', { width: size, height: size, viewBox: '0 0 24 24', 'aria-hidden': true, style: { display: 'block' } },
        h('path', {
          d: 'M4 5.5h16v10.5H4z M2.5 19h19 M9.5 16v3 M14.5 16v3',
          fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round',
        }),
      )
    }

    function FolderGlyph({ size = 15, open = false }) {
      return h('svg', { width: size, height: size, viewBox: '0 0 24 24', 'aria-hidden': true, style: { display: 'block' } },
        h('path', {
          d: open
            ? 'M3.5 8.5h17l-1.8 10H5.3z M3.5 8.5V6a1.5 1.5 0 0 1 1.5-1.5h4l2 2h8A1.5 1.5 0 0 1 20.5 8v.5'
            : 'M3.5 7.5A1.5 1.5 0 0 1 5 6h4l2 2h8a1.5 1.5 0 0 1 1.5 1.5v8A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z',
          fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round',
        }),
      )
    }

    function PlusGlyph({ size = 14 }) {
      return h('svg', { width: size, height: size, viewBox: '0 0 24 24', 'aria-hidden': true, style: { display: 'block' } },
        h('path', { d: 'M12 5v14 M5 12h14', fill: 'none', stroke: 'currentColor', strokeWidth: 1.9, strokeLinecap: 'round' }),
      )
    }

    function SearchGlyph({ size = 15 }) {
      return h('svg', { width: size, height: size, viewBox: '0 0 24 24', 'aria-hidden': true, style: { display: 'block' } },
        h('circle', { cx: 10.5, cy: 10.5, r: 6, fill: 'none', stroke: 'currentColor', strokeWidth: 1.8 }),
        h('path', { d: 'M15 15l5 5', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' }),
      )
    }

    function ChevronGlyph({ open = false, size = 11 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', 'aria-hidden': true,
        style: { display: 'block', transform: open ? 'rotate(90deg)' : 'none', transition: 'transform .12s ease' },
      }, h('path', { d: 'M9 5l7 7-7 7', fill: 'none', stroke: 'currentColor', strokeWidth: 2.2, strokeLinecap: 'round', strokeLinejoin: 'round' }))
    }

    function PinGlyph({ filled = false, size = 14 }) {
      return h('svg', { width: size, height: size, viewBox: '0 0 24 24', 'aria-hidden': true, style: { display: 'block' } },
        h('g', { transform: 'rotate(32 12 12)' },
          h('path', {
            d: 'M9 4h6 M10 4v5.2c0 1.1-.45 2.1-1.25 2.8L6.8 14h10.4l-1.95-2c-.8-.7-1.25-1.7-1.25-2.8V4 M12 14v6',
            fill: filled ? 'currentColor' : 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round',
          }),
        ),
      )
    }

    function StarGlyph({ filled = false, size = 14 }) {
      return h('svg', { width: size, height: size, viewBox: '0 0 24 24', 'aria-hidden': true, style: { display: 'block' } },
        h('path', {
          d: 'M11.52 2.3a.54.54 0 0 1 .96 0l2.31 4.68a2.12 2.12 0 0 0 1.6 1.16l5.16.75a.54.54 0 0 1 .3.91l-3.74 3.64a2.12 2.12 0 0 0-.61 1.88l.88 5.14a.54.54 0 0 1-.78.56l-4.62-2.43a2.12 2.12 0 0 0-1.97 0l-4.62 2.43a.54.54 0 0 1-.77-.56l.88-5.14a2.12 2.12 0 0 0-.61-1.88L2.16 9.8a.54.54 0 0 1 .3-.91l5.16-.75a2.12 2.12 0 0 0 1.6-1.16z',
          fill: filled ? 'currentColor' : 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round',
        }),
      )
    }

    function MoreGlyph({ size = 15 }) {
      return h('svg', { width: size, height: size, viewBox: '0 0 24 24', 'aria-hidden': true, style: { display: 'block' } },
        h('circle', { cx: 5.5, cy: 12, r: 1.35, fill: 'currentColor' }),
        h('circle', { cx: 12, cy: 12, r: 1.35, fill: 'currentColor' }),
        h('circle', { cx: 18.5, cy: 12, r: 1.35, fill: 'currentColor' }),
      )
    }

    function SlidersGlyph({ size = 15 }) {
      return h('svg', { width: size, height: size, viewBox: '0 0 24 24', 'aria-hidden': true, style: { display: 'block' } },
        h('path', {
          d: 'M4 7h9 M17 7h3 M4 17h3 M11 17h9 M13 4.5v5 M7 14.5v5',
          fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round',
        }),
      )
    }

    function ArchiveGlyph({ size = 14 }) {
      return h('svg', { width: size, height: size, viewBox: '0 0 24 24', 'aria-hidden': true, style: { display: 'block' } },
        h('rect', { x: '3.5', y: '4', width: '17', height: '4.5', rx: '1.2', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5 }),
        h('path', { d: 'M5 8.5V18a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8.5 M10 12.5h4', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' }),
      )
    }

    // Session list presentation follows the native DSH / Codex-UI workspace
    // tree: a workspace starts folded unless it holds the current session, and
    // an open workspace previews at most five sessions (running and selected
    // sessions stay visible) before offering "show N more". Everything that
    // can be a hover affordance lives in CSS, so moving the pointer over a
    // large tree no longer re-renders the whole sidebar on every row.
    const SIDEBAR_PREVIEW_LIMIT = 5
    const SIDEBAR_PREVIEW_MAX = 10
    const SIDEBAR_CSS = `
.dsb-icon-button{appearance:none;border:none;background:transparent;color:var(--dsw-alias-label-secondary,#5b6573);width:24px;height:24px;border-radius:5px;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;flex:0 0 auto;padding:0}
.dsb-icon-button:hover{background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-2,#eef1f5));color:var(--dsw-alias-label-primary,#1f2328)}
.dsb-icon-button:focus-visible,.dsb-row:focus-visible,.dsb-overflow:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,#2f6fed);outline-offset:-2px}
.dsb-section-label{font-size:12px;font-weight:500;letter-spacing:.2px;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary,#5b6573))}
.dsb-device{border-top:1px solid var(--dsw-alias-border-l1,#d8dee6)}
.dsb-device-row{display:flex;align-items:center;gap:7px;height:34px;padding:0 6px;border-radius:6px;cursor:pointer}
.dsb-device-row:hover{background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-2,#eef1f5))}
.dsb-row{display:flex;align-items:center;gap:7px;height:30px;min-width:0;border-radius:6px;cursor:pointer;box-sizing:border-box}
.dsb-row:hover{background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-2,#eef1f5))}
.dsb-project{padding:0 6px 0 20px}
.dsb-project-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px;line-height:20px}
.dsb-project[data-current="true"] .dsb-project-title{font-weight:500}
.dsb-count{flex:0 0 auto;font-size:10.5px;line-height:16px;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary,#5b6573));font-variant-numeric:tabular-nums}
.dsb-folder,.dsb-chevron{flex:0 0 auto;align-items:center;justify-content:center;width:15px;height:20px;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary,#5b6573))}
.dsb-folder{display:inline-flex}
.dsb-chevron{display:none}
.dsb-project[data-open="true"] .dsb-folder{color:var(--dsw-alias-label-secondary,var(--dsw-alias-label-primary,#5b6573))}
.dsb-project[data-current="true"] .dsb-folder{color:var(--dsw-alias-state-business-primary,#2f6fed)}
@media(hover:hover){
  .dsb-project:hover .dsb-folder{display:none}
  .dsb-project:hover .dsb-chevron{display:inline-flex}
  .dsb-ws-actions{display:none}
  .dsb-project:hover .dsb-ws-actions,.dsb-project:focus-within .dsb-ws-actions{display:inline-flex}
}
.dsb-project:focus-visible .dsb-folder{display:none}
.dsb-project:focus-visible .dsb-chevron{display:inline-flex}
.dsb-folder svg,.dsb-chevron svg{display:block}
.dsb-chevron svg{transform:rotate(0deg);transition:transform .15s cubic-bezier(.2,0,0,1)}
.dsb-project[data-open="true"] .dsb-chevron svg{transform:rotate(90deg)}
.dsb-ws-actions{display:inline-flex;align-items:center;gap:1px;flex:none}
.dsb-children{display:grid;grid-template-rows:0fr;opacity:0;transition:grid-template-rows .18s cubic-bezier(.2,0,0,1),opacity .18s ease}
.dsb-children[data-open="true"]{grid-template-rows:1fr;opacity:1}
.dsb-children-inner{min-height:0;overflow:hidden;display:flex;flex-direction:column;gap:1px;margin-left:18px;padding-left:8px;border-left:1px solid var(--dsw-alias-border-l1,#d8dee6)}
.dsb-session{padding:0 6px}
/* Only the row wrapper paints the selected/hover fill (native Rows.module.css applies the
   token once to .sessionRow). Painting it on the inner button as well double-mixed the
   translucent hover token, so a selected row rendered darker than an ordinary hover. */
.dsb-dot{width:6px;height:6px;border-radius:999px;flex:0 0 auto;background:var(--dsw-alias-state-idle-primary,#8b949e)}
.dsb-session[data-running="true"] .dsb-dot{background:var(--dsw-alias-state-success-primary,#22c55e)}
.dsb-dot[data-dot="done"]{background:var(--dsw-alias-state-success-primary,#22c55e)}
.dsb-dot[data-dot="live"]{background:var(--dsw-alias-state-idle-primary,#8b949e)}
.dsb-leading{width:16px;height:20px;display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto}
.dsb-row-wrap{position:relative;display:flex;align-items:center;min-width:0;border-radius:6px}
.dsb-row-wrap:hover{background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-2,#eef1f5))}
.dsb-row-wrap[data-selected="true"]{background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-2,#eef1f5))}
.dsb-hit{flex:1;min-width:0;display:flex;align-items:center;gap:6px;height:30px;padding:0;border:0;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer;border-radius:6px}
.dsb-hit:focus-visible,.dsb-menu-btn:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,#2f6fed);outline-offset:-2px}
.dsb-trailing{display:inline-flex;align-items:center;gap:4px;flex:none;padding-right:4px}
.dsb-menu-btn{appearance:none;border:none;background:transparent;width:24px;height:24px;border-radius:5px;display:inline-flex;align-items:center;justify-content:center;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary,#5b6573));cursor:pointer;padding:0;flex:none}
.dsb-menu-btn:hover{background:var(--dsw-alias-bg-layer-3,var(--dsw-alias-interactive-bg-hover,#e3e8ef));color:var(--dsw-alias-label-primary,#1f2328)}
.dsb-menu-backdrop{position:fixed;inset:0;z-index:1200;background:transparent}
.dsb-menu-pop{position:fixed;z-index:1201;min-width:208px;max-height:70vh;overflow:auto;padding:5px;border-radius:10px;background:var(--dsw-alias-bg-layer-1,var(--dsw-alias-bg-base,#fff));border:1px solid var(--dsw-alias-border-l2,var(--dsw-alias-border-l1,#d8dee6));box-shadow:0 12px 32px rgba(0,0,0,.18);color:var(--dsw-alias-label-primary,#1f2328);font-size:13px}
.dsb-menu-item{display:flex;align-items:center;gap:8px;width:100%;min-height:32px;padding:4px 10px;border:0;border-radius:6px;background:transparent;color:inherit;font:inherit;font-size:12.5px;text-align:left;cursor:pointer;box-sizing:border-box}
.dsb-menu-item:hover,.dsb-menu-item:focus-visible{background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-2,#eef1f5));outline:none}
.dsb-menu-item[data-danger="true"]{color:var(--dsw-alias-state-error-primary,#cf222e)}
.dsb-menu-item[data-checked="true"]{font-weight:600;color:var(--dsw-alias-state-business-primary,#2f6fed)}
.dsb-menu-sep{height:1px;margin:4px 6px;background:var(--dsw-alias-border-l1,#e5e9f0)}
.dsb-menu-label{padding:5px 10px 3px;font-size:11px;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary,#5b6573))}
.dsb-notice{position:fixed;left:16px;bottom:56px;z-index:1190;display:flex;align-items:center;gap:10px;max-width:340px;padding:8px 12px;border-radius:10px;background:var(--dsw-alias-bg-layer-1,#fff);border:1px solid var(--dsw-alias-border-l2,#d8dee6);box-shadow:0 8px 24px rgba(0,0,0,.14);font-size:12px;color:var(--dsw-alias-label-primary,#1f2328)}
.dsb-tab{appearance:none;border:none;border-bottom:2px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary,#5b6573);padding:8px 12px;font-size:13px;line-height:20px;cursor:pointer;margin-bottom:-1px}
.dsb-tab:hover{color:var(--dsw-alias-label-primary,#1f2328)}
.dsb-tab[data-on="true"]{color:var(--dsw-alias-label-primary,#1f2328);border-bottom:2px solid var(--dsw-alias-brand-primary,var(--dsw-alias-state-business-primary,#2f6fed));font-weight:600}
.dsb-toast{position:fixed;right:24px;bottom:24px;z-index:9999;max-width:min(520px,calc(100vw - 48px));display:flex;align-items:center;gap:10px;padding:10px 14px;border-radius:10px;font-size:12.5px;line-height:18px;background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#1f2328);border:1px solid var(--dsw-alias-border-primary,#d8dee6);box-shadow:0 8px 28px rgba(0,0,0,.18)}
.dsb-toast[data-kind="ok"]{border-left:3px solid #16a34a}
.dsb-toast[data-kind="err"]{border-left:3px solid #cf222e}
.dsb-toast-close{appearance:none;border:none;background:transparent;color:inherit;opacity:.65;cursor:pointer;font-size:14px;padding:0 2px;line-height:1}
.dsb-session-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px;line-height:20px}
.dsb-session[data-archived="true"] .dsb-session-title{color:var(--dsw-alias-label-caption,var(--dsw-alias-label-tertiary,#888))}
.dsb-tag{flex:0 0 auto;display:inline-flex;align-items:center;height:18px;padding:0 5px;border-radius:4px;font-size:10.5px;line-height:18px;color:var(--dsw-alias-label-secondary,#5b6573);background:var(--dsw-alias-bg-layer-2,#eef1f5);white-space:nowrap}
.dsb-tag[data-tone="warning"]{color:var(--dsw-alias-state-warn-primary,#9a6700);background:var(--dsw-alias-state-warn-bg,rgba(217,119,6,.12))}
.dsb-tag[data-tone="error"]{color:var(--dsw-alias-state-error-primary,#cf222e);background:var(--dsw-alias-state-error-bg,rgba(207,34,46,.1))}
.dsb-tag[data-tone="running"]{color:var(--dsw-alias-state-business-primary,#2f6fed);background:var(--dsw-alias-state-business-bg,rgba(47,111,237,.1))}
.dsb-time{flex:0 0 auto;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary,#8b949e));font-variant-numeric:tabular-nums;opacity:.85}
.dsb-session{position:relative;padding-left:2px;padding-right:2px}
.dsb-meta{display:inline-flex;align-items:center;gap:5px;flex:none;padding-right:6px}
.dsb-session-actions{display:inline-flex;align-items:center;gap:1px;flex:none;padding-right:4px}
.dsb-action-btn{appearance:none;border:none;background:transparent;width:22px;height:24px;border-radius:5px;display:none;align-items:center;justify-content:center;padding:0;color:var(--dsw-alias-label-tertiary,rgba(176,182,192,.8));cursor:pointer;transition:background .12s ease,color .12s ease}
.dsb-action-btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.1));color:var(--dsw-alias-label-primary,#1f2328)}
.dsb-action-btn[data-on="true"]{display:inline-flex;color:var(--dsw-alias-label-secondary,rgba(225,229,236,.92))}
.dsb-action-btn[data-on="true"]:hover{color:var(--dsw-alias-label-primary,#fff)}
@media(hover:hover){
  .dsb-row-wrap.dsb-session-wrap:hover .dsb-meta,
  .dsb-row-wrap.dsb-session-wrap:focus-within .dsb-meta{display:none}
  .dsb-row-wrap.dsb-session-wrap:hover .dsb-action-btn,
  .dsb-row-wrap.dsb-session-wrap:focus-within .dsb-action-btn{display:inline-flex}
}
@media(hover:none){
  .dsb-action-btn{display:inline-flex}
  .dsb-meta{display:none}
}
.dsb-pin-mark{width:13px;height:13px;display:inline-flex;color:var(--dsw-alias-label-secondary,var(--dsw-alias-label-tertiary,#8b949e));flex:none}
.dsb-pin-mark svg{width:13px;height:13px}
.dsb-fav-star{display:inline-flex;flex:none;color:var(--dsw-alias-label-secondary,var(--dsw-alias-label-tertiary,#8b949e))}
.dsb-fav-star svg{width:13px;height:13px}
.dsb-section-band{display:flex;align-items:center;gap:5px;height:30px;margin-top:6px;padding:0 6px;border-radius:6px;cursor:pointer;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary,#5b6573));font-size:12px;font-weight:500}
.dsb-section-band:hover{background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-2,#eef1f5));color:var(--dsw-alias-label-secondary,#5b6573)}
.dsb-section-band-label{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsb-dialog-input{box-sizing:border-box;width:100%;height:36px;padding:0 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l4,#cfd6df);background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#1f2328);font-size:14px;outline:none}
.dsb-dialog-input:focus{border-color:var(--dsw-alias-state-business-primary,#2f6fed)}
.dsb-dialog-error{margin-top:10px;font-size:12px;color:var(--dsw-alias-state-error-primary,#cf222e)}
.dsb-dialog-area{box-sizing:border-box;width:100%;min-height:84px;padding:8px 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l4,#cfd6df);background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#1f2328);font-size:13px;line-height:20px;resize:vertical;outline:none;font-family:inherit}
.dsb-dialog-status{margin-top:10px;font-size:12px;color:var(--dsw-alias-label-secondary,#5b6573)}
.dsb-overflow{appearance:none;border:none;background:transparent;display:block;width:100%;height:28px;padding:0 6px 0 19px;border-radius:6px;cursor:pointer;text-align:left;font:inherit;font-size:12px;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary,#5b6573))}
.dsb-overflow:hover{color:var(--dsw-alias-label-secondary,#5b6573);background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-2,#eef1f5))}
.dsb-empty-session{padding:6px 6px 8px;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary,#5b6573));font-size:12px;line-height:18px}
@media(prefers-reduced-motion:reduce){.dsb-chevron svg,.dsb-children,.dsb-actions{transition:none}}
`

    /**
     * The fused workspace tree in the native sidebar seat. It replaces the
     * shipped WorkspaceBrowser so remote devices can share the exact same
     * grammar: a device header, its workspaces, and each workspace's sessions.
     */
    function SidebarBridgeInner(props = {}) {
      const { useWorkspaces, useSessionStatus, useContextMenu, useSessionAccess, useWorkspaceAccess, renderFactorySlot } = props
      const locale = useLocale()
      const t = useMemo(() => createTranslator(locale), [locale])
      const [status, setStatus] = useState(null)
      const [groups, setGroups] = useState([])
      const [error, setError] = useState('')
      // Temporary one-line hint under the section title (auto-dismisses); separate
      // from `error`, which is a persistent banner for hard failures.
      const [hint, setHint] = useState('')
      const hintTimerRef = useRef(null)
      const flashHint = useCallback((text, ms = 5000) => {
        if (hintTimerRef.current !== null) clearTimeout(hintTimerRef.current)
        setHint(text)
        hintTimerRef.current = setTimeout(() => { hintTimerRef.current = null; setHint('') }, ms)
      }, [])
      const [query, setQuery] = useState('')
      const [showSearch, setShowSearch] = useState(false)
      const [collapsedDevices, setCollapsedDevices] = useState({})
      const [openWorkspaces, setOpenWorkspaces] = useState({})
      const [expandedSessions, setExpandedSessions] = useState({})
      const [selectedKey, setSelectedKey] = useState('')
      const [currentSessionId, setCurrentSessionId] = useState('')
      const [favorites, setFavorites] = useState(() => readStoredIdSet(FAVORITES_STORAGE_KEY))
      const [pinnedWorkspaces, setPinnedWorkspaces] = useState(() => readStoredIdSet(PINNED_WORKSPACES_STORAGE_KEY))
      const [hostPinned, setHostPinned] = useState(() => new Set())
      const [hostArchived, setHostArchived] = useState(() => new Set())
      // `${peer}:${sessionId}` → an archive click is in flight / not yet reflected by a
      // host snapshot. Lets the row disappear the instant it is clicked.
      const [pendingArchived, setPendingArchived] = useState(() => new Set())
      const [liveStatusMap, setLiveStatusMap] = useState(() => new Map())
      const [initialView] = useState(readViewOptions)
      const [groupMode, setGroupMode] = useState(initialView.groupMode)
      const [archivedFilter, setArchivedFilter] = useState(initialView.archivedFilter)
      const [onlyFilter, setOnlyFilter] = useState(initialView.onlyFilter)
      useEffect(() => {
        try { localStorage.setItem(VIEW_OPTIONS_STORAGE_KEY, JSON.stringify({ groupMode, archivedFilter, onlyFilter })) } catch { /* ignore */ }
      }, [groupMode, archivedFilter, onlyFilter])
      const [collapsedSections, setCollapsedSections] = useState({})
      const [viewMenuOpen, setViewMenuOpen] = useState(false)
      const viewBtnRef = useRef(null)
      const [customMenu, setCustomMenu] = useState(null)
      const [dialog, setDialog] = useState(null)
      const [notice, setNotice] = useState(null)
      const menuBindings = typeof useContextMenu === 'function' ? useContextMenu() : null
      const workspaceSnapshot = typeof useWorkspaces === 'function' ? useWorkspaces((snapshot) => snapshot) : null
      const sessionStatusSnapshot = typeof useSessionStatus === 'function' ? useSessionStatus((snapshot) => snapshot) : null
      const everOpenedRef = useRef(new Set())
      const revealedCurrentRef = useRef('')
      const revealedSelectionRef = useRef('')
      const noticeTimerRef = useRef(null)
      // A poll must never stack on top of a slow one: every tick used to start
      // another full workspace read while the previous one was still waiting.
      const refreshingRef = useRef(false)
      const lastStatusRef = useRef(null)
      const statusFailuresRef = useRef(0)
      const refreshRetryRef = useRef(null)

      const refreshStatus = useCallback(async () => {
        try {
          const data = await api('status')
          lastStatusRef.current = data
          statusFailuresRef.current = 0
          if (refreshRetryRef.current !== null) {
            clearTimeout(refreshRetryRef.current)
            refreshRetryRef.current = null
          }
          setStatus(data)
          setError('')
          return data
        } catch (failure) {
          statusFailuresRef.current += 1
          const message = String(failure?.message ?? failure)
          const transient = failure?.code === 'client/timeout' || failure?.name === 'TimeoutError' || message.includes('请求超时')
          // A slow poll is not a broken sidebar: keep the last good snapshot and retry
          // silently in the background. Only surface an error when nothing was ever loaded.
          if (lastStatusRef.current === null && statusFailuresRef.current >= 2) setError(message)
          if (!transient) {
            if (lastStatusRef.current === null) setError(message)
          }
          return null
        }
      }, [])

      // Generation guard discards slow stale responses when a newer refresh already finished.
      const groupsGenRef = useRef(0)
      const refreshGroups = useCallback(async (snapshot) => {
        if (snapshot === null) return
        const gen = ++groupsGenRef.current
        const peers = Array.isArray(snapshot.peers) ? snapshot.peers : []
        const tasks = [
          api('workspaces?peer=local')
            .then((data) => ({ peer: 'local', device: data.device, workspaces: data.workspaces ?? [], loose: data.loose ?? [], error: '' }))
            .catch((failure) => ({ peer: 'local', __failed: true, error: String(failure?.message ?? failure) })),
          ...peers.map((peer) => {
            if (!peer.online) return Promise.resolve({ peer: peer.id, device: peer, __offline: true })
            return api(`workspaces?peer=${encodeURIComponent(peer.id)}`)
              .then((remote) => ({ peer: peer.id, device: { ...peer, ...(remote.device ?? {}) }, workspaces: remote.workspaces ?? [], loose: remote.loose ?? [], error: '' }))
              .catch((failure) => ({ peer: peer.id, device: peer, __failed: true, error: String(failure?.message ?? failure) }))
          }),
        ]
        // Fetch ALL devices in parallel and apply ONE atomic state update — never clear
        // a peer's tree in between polls (which used to unmount/remount GoodLuck every 10s).
        const settled = await Promise.all(tasks)
        if (gen !== groupsGenRef.current) return

        setGroups((current) => {
          const prevByPeer = new Map(current.map((g) => [g.peer, g]))
          const next = []
          for (const item of settled) {
            const prev = prevByPeer.get(item.peer)
            if (item.__offline || item.__failed) {
              // Preserve last known workspaces on transient offline/failure so UI never blinks empty.
              if (prev !== undefined) next.push({ ...prev, device: { ...prev.device, ...(item.device ?? {}), online: item.__offline ? false : prev.device?.online } })
              else next.push({ peer: item.peer, device: item.device ?? snapshot.device, workspaces: [], loose: [], error: item.error ?? t('offline') })
              continue
            }
            if (prev !== undefined
                && prev.error === ''
                && JSON.stringify(prev.workspaces) === JSON.stringify(item.workspaces)
                && JSON.stringify(prev.loose) === JSON.stringify(item.loose)) {
              // Identical data — reuse exact previous group object so React skips subtree reconciliation.
              next.push(prev)
            } else {
              next.push(item)
            }
          }
          if (next.length === current.length && next.every((g, i) => g === current[i])) return current
          return next
        })
      }, [t])

      const refreshAll = useCallback(async () => {
        if (refreshingRef.current) return
        refreshingRef.current = true
        try {
          const snapshot = await refreshStatus()
          if (snapshot !== null) await refreshGroups(snapshot)
          else if (refreshRetryRef.current === null) {
            // The 10 s poll would wait too long after a transient timeout; retry sooner.
            refreshRetryRef.current = setTimeout(() => {
              refreshRetryRef.current = null
              void refreshAll()
            }, 3000)
          }
        } finally {
          refreshingRef.current = false
        }
      }, [refreshStatus, refreshGroups])

      // Pin and archive sets come straight from the Host registry so the
      // sidebar stays in sync with native shortcuts, context menus and other
      // windows. We read the live sets from workspaces.list when available and
      // mirror bridge-payload pin/archive arrays into state so a fresh pin or
      // archive always reaches React even before a stream frame arrives.
      useEffect(() => {
        const pinnedIds = new Set()
        const archivedIds = new Set()
        const source = workspaceSnapshot ?? pluginCtx?.workspaces?.list
        try {
          const snap = source?.getSnapshot?.()
          if (Array.isArray(snap?.pinnedSessionIds)) for (const id of snap.pinnedSessionIds) pinnedIds.add(id)
          if (Array.isArray(snap?.archivedSessionIds)) for (const id of snap.archivedSessionIds) archivedIds.add(id)
        } catch { /* ignore */ }
        for (const group of groups) {
          if (group.peer !== 'local') continue
          for (const workspace of group.workspaces ?? []) {
            for (const session of workspace.sessions ?? []) {
              if (session.pinned) pinnedIds.add(session.id)
              if (session.archived) archivedIds.add(session.id)
            }
          }
          for (const session of group.loose ?? []) {
            if (session.pinned) pinnedIds.add(session.id)
            if (session.archived) archivedIds.add(session.id)
          }
        }
        setHostPinned(pinnedIds)
        setHostArchived(archivedIds)
      }, [groups, workspaceSnapshot])
      useEffect(() => {
        const source = workspaceSnapshot ?? pluginCtx?.workspaces?.list
        if (!source?.getSnapshot) return undefined
        const sync = () => {
          try {
            const snap = source.getSnapshot()
            if (Array.isArray(snap.pinnedSessionIds)) setHostPinned(new Set(snap.pinnedSessionIds))
            if (Array.isArray(snap.archivedSessionIds)) setHostArchived(new Set(snap.archivedSessionIds))
          } catch {
            /* snapshot still warming up */
          }
        }
        sync()
        try { return source.subscribe(sync) } catch { return undefined }
      }, [workspaceSnapshot])

      // Drop the optimistic 「archived」 marker as soon as the host/peer snapshot
      // agrees, so the row's state stays authoritative (and a failed archive is
      // reverted explicitly in archiveSession's catch).
      useEffect(() => {
        if (pendingArchived.size === 0) return
        let next = null
        for (const key of pendingArchived) {
          const idx = key.indexOf(':')
          if (idx < 0) continue
          const peer = key.slice(0, idx)
          const id = key.slice(idx + 1)
          let real = false
          if (peer === 'local') {
            real = hostArchived.has(id)
          } else {
            const g = groups.find((item) => item.peer === peer)
            if (g !== undefined) {
              const all = [...(g.loose ?? [])]
              for (const w of g.workspaces ?? []) for (const s of w.sessions ?? []) all.push(s)
              real = all.some((s) => s.id === id && s.archived === true)
            }
          }
          if (real) {
            if (next === null) next = new Set(pendingArchived)
            next.delete(key)
          }
        }
        if (next !== null) setPendingArchived(next)
      }, [pendingArchived, hostArchived, groups])

      useEffect(() => {
        if (sessionStatusSnapshot instanceof Map) {
          setLiveStatusMap(sessionStatusSnapshot)
          return
        }
        const source = pluginCtx?.get?.('uiSession:sessionStatus') ?? pluginCtx?.get?.('uiSession')?.sessionStatus
        if (!source?.getSnapshot) return undefined
        const sync = () => setLiveStatusMap(source.getSnapshot())
        sync()
        try { return source.subscribe(sync) } catch { return undefined }
      }, [sessionStatusSnapshot])

      useEffect(() => () => {
        if (noticeTimerRef.current !== null) clearTimeout(noticeTimerRef.current)
        if (refreshRetryRef.current !== null) { clearTimeout(refreshRetryRef.current); refreshRetryRef.current = null }
        if (hintTimerRef.current !== null) { clearTimeout(hintTimerRef.current); hintTimerRef.current = null }
      }, [])

      const showNotice = useCallback((text, action) => {
        if (noticeTimerRef.current !== null) clearTimeout(noticeTimerRef.current)
        setNotice({ text, action })
        noticeTimerRef.current = setTimeout(() => setNotice(null), 5000)
      }, [])

      const runPeerAction = useCallback(async (peer, kind, payload = {}, silent = false, options = null) => {
        try {
          const result = await api(`action/${kind}`, { peer, ...payload })
          if (options?.refresh !== false) await refreshAll()
          return result
        } catch (failure) {
          if (!silent) showNotice(t('actionFailed', { message: String(failure?.message ?? failure) }))
          throw failure
        }
      }, [refreshAll, showNotice, t])

      useEffect(() => {
        void refreshAll()
        const timer = setInterval(() => void refreshAll(), 10_000)
        return () => clearInterval(timer)
      }, [refreshAll])

      // When a NEW device appears in paired list, load groups immediately via the locked refreshAll.
      const prevPeerCountRef = useRef(null)
      useEffect(() => {
        const count = status?.peers?.length ?? 0
        if (prevPeerCountRef.current !== null && count !== prevPeerCountRef.current) {
          void refreshAll()
        }
        prevPeerCountRef.current = count
      }, [status?.peers?.length, refreshAll])

      const workspaceKeyOfSession = (sessionId) => {
        for (const group of groups) {
          for (const workspace of group.workspaces ?? []) {
            if ((workspace.sessions ?? []).some((session) => session.id === sessionId)) {
              return `${group.peer}:${workspace.id}`
            }
          }
          if ((group.loose ?? []).some((session) => session.id === sessionId)) return `${group.peer}:__loose`
        }
        return ''
      }

      // Only the workspace holding the session on screen opens on first paint.
      // Re-renders from the poll do not re-open something the user folded.
      useEffect(() => {
        if (currentSessionId === '' || groups.length === 0) return
        if (revealedCurrentRef.current === currentSessionId) return
        const key = workspaceKeyOfSession(currentSessionId)
        if (key === '') return
        revealedCurrentRef.current = currentSessionId
        setOpenWorkspaces((current) => (current[key] === true ? current : { ...current, [key]: true }))
      }, [groups, currentSessionId])

      // Selecting a session from the remote workbench or a search result also
      // reveals its workspace in the tree.
      useEffect(() => {
        if (selectedKey === '' || groups.length === 0) return
        if (revealedSelectionRef.current === selectedKey) return
        const split = selectedKey.indexOf(':')
        if (split < 0) return
        const peer = selectedKey.slice(0, split)
        const key = workspaceKeyOfSession(selectedKey.slice(split + 1))
        if (key === '' || !key.startsWith(`${peer}:`)) return
        revealedSelectionRef.current = selectedKey
        setOpenWorkspaces((current) => (current[key] === true ? current : { ...current, [key]: true }))
      }, [selectedKey, groups])

      // The native session store tells us which local session is on screen.
      // Its list snapshot is already loaded for the app, so reading it does not
      // start another request.
      useEffect(() => {
        const service = pluginCtx?.get?.('sessions')
        if (service?.list?.getSnapshot === undefined) return undefined
        const sync = () => {
          try {
            const snapshot = service.list.getSnapshot()
            let present = Object.values(snapshot.byId ?? {}).find((row) => ((row.retainedBy?.mainView ?? 0) > 0))
            // Follow a subagent/side conversation to its root session, just
            // like the native workspace browser's currentRowSessionId().
            const seen = new Set()
            while (present !== undefined && (present.origin === 'subagent' || present.origin === 'side') && present.parentId !== undefined && !seen.has(present.id)) {
              seen.add(present.id)
              present = snapshot.byId?.[present.parentId]
            }
            setCurrentSessionId(present?.id ?? '')
          } catch {
            setCurrentSessionId('')
          }
        }
        sync()
        try {
          return service.list.subscribe(sync)
        } catch {
          return undefined
        }
      }, [])

      useEffect(() => bridgeUi.subscribe((event) => {
        if (event.type === 'selection') {
          setSelectedKey(event.selection === null ? '' : `${event.selection.peer}:${event.selection.id ?? event.selection.workspaceId}`)
        }
        if (event.type === 'refresh') void refreshAll()
        if (event.type === 'favorites') setFavorites(new Set(event.favorites))
      }), [refreshAll])

      const addWorkspace = async () => {
        try {
          const directory = await pluginCtx?.uiWorkspace?.pickDirectory?.()
          if (directory === null || directory === undefined) return
          const workspace = await pluginCtx?.workspaces?.create?.({ path: directory })
          if (workspace?.id !== undefined) await pluginCtx?.uiWorkspace?.openWorkspace?.(workspace.id)
          await refreshAll()
        } catch (failure) {
          setError(String(failure?.message ?? failure))
        }
      }

      const createSession = async (group, workspace) => {
        try {
          if (group.peer === 'local') {
            pluginCtx?.uiWorkspace?.startSession?.(workspace.id)
            return
          }
          const created = await api('session/create', { peer: group.peer, workspaceId: workspace.id })
          bridgeUi.select({ peer: group.peer, workspaceId: workspace.id, id: created.sessionId })
          pluginCtx?.layout?.selectPanel?.('device-bridge')
        } catch (failure) {
          flashHint(`${t('newSession')}：${String(failure?.message ?? failure)}`)
        }
      }

      const openSession = (group, workspace, session) => {
        // Remote pick: claim the highlight for that remote row (it is not a
        // `local:` key, so remoteFocusKey wins over currentSessionId).
        setSelectedKey(`${group.peer}:${session.id}`)
        const isLocalSession = group.peer === 'local'
          || (status?.device?.id !== undefined && group.device?.id === status.device.id)
        if (isLocalSession) {
          // Local pick: close the remote overlay, then ask the native workspace
          // navigation to retain this session in the main view. The method MUST
          // be called as a member expression (`uiWorkspace.openSession(id)`): a
          // detached `const open = uiWorkspace.openSession; open(id)` loses the
          // receiver and `this` is undefined inside the native navigation class
          // — every click then threw and no conversation could be switched.
          bridgeUi.closeRemoteSession()
          // Also clear any lingering remote selection state on the controller so
          // a previously opened remote row can never win the focus again.
          pluginCtx?.layout?.selectPanel?.(null)
          // Arm the clicked local id as the fallback highlight immediately; it
          // stays only until the native store echoes the new retained id, at
          // which point localFocusKey follows currentSessionId, so at most one
          // row is ever lit.
          setSelectedKey(`local:${session.id}`)
          try {
            const uiWorkspace = pluginCtx?.uiWorkspace
            if (uiWorkspace !== undefined && typeof uiWorkspace.openSession === 'function') {
              const result = uiWorkspace.openSession(session.id)
              if (result !== undefined && result !== null && typeof result.then === 'function') {
                result.catch(() => { setSelectedKey(`local:${session.id}`) })
              }
            }
          } catch (error) {
            console.error('[dsh-device-bridge] uiWorkspace.openSession failed:', error)
          }
          return
        }
        const peerId = group.peer
        const peerInfo = (status?.peers ?? []).find((p) => p.id === peerId)
        const realPeerName = group.device?.name && group.device.name !== 'MacBook.local'
          ? group.device.name
          : (peerInfo?.name ?? group.device?.name ?? `设备 ${String(peerId).slice(-6)}`)
        bridgeUi.openRemoteSession({
          peer: peerId,
          peerName: realPeerName,
          workspaceId: workspace.id,
          workspaceTitle: workspace.title,
          id: session.id,
          title: session.title || t('untitledSession'),
        })
      }

      // Unified view of pin / archive / running / pending-interaction facts for
      // both local and remote sessions. Local sessions read live Host state
      // first and fall back to the last bridge payload; remote sessions carry
      // pin/archive flags from their own Host and live inside this device's
      // favorite list for cross-device quick access.
      const sessionFacts = (peer, session) => {
        const live = peer === 'local' ? liveStatusMap.get?.(session.id) : undefined
        const archived = pendingArchived.has(`${peer}:${session.id}`)
          ? true
          : (peer === 'local' ? hostArchived.has(session.id) : session.archived === true)
        const pinned = peer === 'local' ? (hostPinned.has(session.id) && !archived) : session.pinned === true
        const favoriteKey = `${peer}:${session.id}`
        const running = live?.running ?? session.running === true
        const pendingKind = live?.pendingInteraction?.kind
        const unread = !archived && (live?.completionUnread === true)
        const failed = !archived && (live?.completionFailed === true)
        let status = null
        if (archived) status = { state: 'idle', tag: null, dot: 'idle' }
        // Match the native sidebar: status is communicated by the leading
        // StateDot spinner / indicator dot alone, never by a text pill next to
        // the session title. Full label goes to title/aria-label for a11y.
        else if (pendingKind === 'approval') status = { state: 'warning', tag: null, label: t('statusWaitingApproval'), dot: 'warning' }
        else if (pendingKind === 'plan-review') status = { state: 'warning', tag: null, label: t('statusPlanReview'), dot: 'warning' }
        else if (pendingKind === 'question') status = { state: 'warning', tag: null, label: t('statusWaitingAnswer'), dot: 'warning' }
        else if (running) status = { state: 'ongoing', tag: null, label: t('statusRunning'), dot: 'ongoing' }
        else if (failed) status = { state: 'error', tag: null, label: t('statusFailed'), dot: 'error' }
        else if (unread) status = { state: 'done', tag: null, dot: 'done' }
        else status = { state: 'idle', tag: null, label: null, dot: session.live ? 'live' : 'idle' }
        return { archived, pinned, favorite: favorites.has(favoriteKey), running, unread, favoriteKey, status }
      }

      const toggleFavorite = (peer, session) => {
        bridgeUi.toggleFavorite(peer, session.id)
      }

      const togglePinnedWorkspace = (group, workspace) => {
        const key = `${group.peer}:${workspace.id}`
        setPinnedWorkspaces((current) => {
          const next = new Set(current)
          if (next.has(key)) next.delete(key)
          else next.add(key)
          writeStoredIdSet(PINNED_WORKSPACES_STORAGE_KEY, next)
          return next
        })
      }

      const togglePinSession = async (group, session, facts) => {
        // Optimistic toggle so the icon flips immediately; reconcile from Host.
        const nextPinned = !facts.pinned
        setHostPinned((current) => {
          const next = new Set(current)
          if (nextPinned) next.add(session.id)
          else next.delete(session.id)
          return next
        })
        if (group.peer === 'local') {
          try {
            if (facts.pinned) await pluginCtx.uiWorkspace.unpinSession(session.id)
            else await pluginCtx.uiWorkspace.pinSession(session.id)
            await refreshAll()
            return
          } catch { /* fall through to bridge API */ }
        }
        await runPeerAction(group.peer, 'session-pin', { sessionId: session.id, pinned: nextPinned })
      }

      const archiveSession = async (group, session, facts, stopActivity = false) => {
        const pendingKey = `${group.peer}:${session.id}`
        const archiving = facts.archived !== true
        const markPending = (on) => {
          setPendingArchived((current) => {
            if (on === current.has(pendingKey)) return current
            const next = new Set(current)
            if (on) next.add(pendingKey)
            else next.delete(pendingKey)
            return next
          })
        }
        // Optimistic: the row leaves the list at the moment of the click instead of
        // waiting for the archive RPC + the full workspace re-list.
        if (archiving) markPending(true)
        try {
          if (group.peer === 'local' && pluginCtx?.uiWorkspace?.archiveSession) {
            await pluginCtx.uiWorkspace.archiveSession(session.id, { stopActivity })
          } else {
            await runPeerAction(group.peer, archiving ? 'session-archive' : 'session-unarchive', { sessionId: session.id, stopActivity }, true, { refresh: false })
          }
          // Re-list in the background — local takes ~0.5 s, a slow remote peer can
          // take seconds; the click must not wait for any of it.
          void refreshAll()
          if (archiving && !stopActivity) {
            showNotice(t('archivedToast'), {
              label: t('unarchive'),
              run: async () => {
                await unarchiveSession(group, session)
              },
            })
          }
        } catch (failure) {
          if (archiving) markPending(false)
          const errCode = failure?.rpcError?.code ?? failure?.code ?? ''
          const activity = failure?.rpcError?.details?.activity ?? failure?.details?.activity ?? failure?.activity
          if (errCode === 'workspace/session-active' || errCode === 'workspace/sessions-active' || (Array.isArray(activity) && activity.length > 0)) {
            setDialog({
              kind: 'confirm',
              title: t('archiveConfirmTitle'),
              description: t('archiveConfirmDesc', { title: session.title || t('untitledSession') }),
              confirmLabel: t('archiveConfirmAction'),
              pendingText: t('archivePending'),
              run: () => archiveSession(group, session, facts, true),
            })
            return
          }
          showNotice(t('actionFailed', { message: String(failure?.message ?? failure) }))
        }
      }

      const unarchiveSession = async (group, session) => {
        try {
          if (group.peer === 'local' && pluginCtx?.uiWorkspace?.unarchiveSession) {
            await pluginCtx.uiWorkspace.unarchiveSession(session.id)
          } else {
            await runPeerAction(group.peer, 'session-unarchive', { sessionId: session.id }, false, { refresh: false })
          }
          void refreshAll()
          showNotice(t('unarchivedToast'))
        } catch (failure) {
          showNotice(t('actionFailed', { message: String(failure?.message ?? failure) }))
        }
      }

      const renameSessionDialog = (group, session) => {
        setDialog({
          kind: 'prompt',
          title: t('renameSessionTitle'),
          fieldLabel: t('fieldSessionName'),
          value: session.title === t('untitledSession') ? '' : session.title,
          confirmLabel: t('rename'),
          onSubmit: async (_req, title) => {
            await runPeerAction(group.peer, 'session-rename', { sessionId: session.id, title })
          },
        })
      }

      const forkSession = async (group, session) => {
        try {
          let childId
          if (group.peer === 'local' && pluginCtx?.uiWorkspace?.forkSession) {
            childId = await pluginCtx.uiWorkspace.forkSession(session.id)
          } else {
            const result = await runPeerAction(group.peer, 'session-fork', { sessionId: session.id }, true)
            childId = result?.sessionId
          }
          await refreshAll()
          if (childId) openSession(group, { id: session.workspaceId, title: '' }, { id: childId })
        } catch (failure) {
          showNotice(t('actionFailed', { message: String(failure?.message ?? failure) }))
        }
      }

      const markReadToggle = async (session, facts) => {
        try {
          const statusSvc = pluginCtx?.get?.('uiSession:sessionStatus') ?? pluginCtx?.get?.('uiSession')?.sessionStatus
          if (statusSvc?.mark) {
            await statusSvc.mark(session.id, !facts.unread)
          } else {
            await runPeerAction('local', 'session-read', { sessionId: session.id, unread: !facts.unread })
          }
        } catch {
          await runPeerAction('local', 'session-read', { sessionId: session.id, unread: !facts.unread })
        }
      }

      // Local sessions use DSH's own shared context menu overlay, so native
      // actions (pin, rename dialog, mark read/unread, fork, archive with stop
      // confirmation and undo toast) plus any third-party session menu items
      // appear exactly as in the stock WorkspaceBrowser.
      const openNativeSessionMenu = (event, session) => {
        event.stopPropagation()
        const target = { kind: 'session', value: { sessionId: session.id, displayTitle: session.title || t('untitledSession') } }
        const point = event.clientX === 0 && event.clientY === 0
          ? { x: event.currentTarget.getBoundingClientRect().left + 24, y: event.currentTarget.getBoundingClientRect().bottom }
          : { x: event.clientX, y: event.clientY }
        const cm = pluginCtx?.get?.('contextMenus')
        if (cm?.open) {
          event.preventDefault()
          cm.open(target, point)
          return
        }
        setCustomMenu({ kind: 'session-fallback', group: { peer: 'local' }, session, x: point.x, y: point.y })
      }

      const openCustomMenuAtPoint = (event, config) => {
        event.preventDefault()
        event.stopPropagation()
        const rect = event.currentTarget.getBoundingClientRect()
        const x = event.clientX === 0 && event.clientY === 0 ? rect.left + 24 : event.clientX
        const y = event.clientY === 0 ? rect.bottom : event.clientY
        setCustomMenu({ ...config, x, y })
      }

      const normalizedQuery = query.trim().toLowerCase()
      const matches = (text) => normalizedQuery === '' || String(text ?? '').toLowerCase().includes(normalizedQuery)

      const keepSessionByFilter = (session, facts) => {
        // Native rule: subagent/side branches belong to their parent Session
        // view, not as top-level sidebar rows; stale blank drafts never show
        // unless they are the currently selected row.
        if (session.origin === 'subagent' || session.origin === 'side') return false
        if (session.blank && session.id !== currentSessionId) return false
        if (archivedFilter === 'hide' && facts.archived) return false
        if (archivedFilter === 'only' && !facts.archived) return false
        if (onlyFilter === 'pinned' && !facts.pinned && !facts.favorite) return false
        if (onlyFilter === 'running' && !(facts.running || facts.status.state === 'ongoing' || facts.status.state === 'warning')) return false
        return true
      }

      const decorateSession = (group, session) => {
        const facts = sessionFacts(group.peer, session)
        const origin = group.peer === 'local' ? pluginCtx?.get?.('sessions')?.list?.getSnapshot?.()?.byId?.[session.id]?.origin : undefined
        return { ...session, origin: origin ?? session.origin, ...facts, statusInfo: facts.status }
      }

      const visible = groups.map((group) => {
        const workspaces = (group.workspaces ?? []).map((workspace) => {
          const decorated = (workspace.sessions ?? []).map((session) => decorateSession(group, session))
          const matched = decorated.filter((session) => matches(session.title) || matches(workspace.title))
          const sessions = matched.filter((session) => keepSessionByFilter(session, session))
          // Keep the native sidebar's priority order: pending approval first,
          // then running turns, then pinned, then most recently updated.
          const rank = (session) => {
            // Exact native sectionMembers order: blank placeholders, then
            // pinned, then recent activity. Running and selected sessions are
            // already kept visible past the 5-row preview watermark below.
            if (session.blank) return 0
            if (session.pinned) return 1
            return 2
          }
          const ordered = [...sessions].sort((left, right) => {
            const diff = rank(left) - rank(right)
            return diff !== 0 ? diff : (right.updatedAt ?? 0) - (left.updatedAt ?? 0)
          })
          return { ...workspace, sessions: ordered, totalCount: workspace.sessions.length }
        })
        const keepAll = matches(group.device?.name) || normalizedQuery === ''
        const filteredWorkspaces = workspaces
          .filter((workspace) => keepAll || workspace.sessions.length > 0 || matches(workspace.title))
          .sort((left, right) => {
            const lp = pinnedWorkspaces.has(`${group.peer}:${left.id}`) ? 1 : 0
            const rp = pinnedWorkspaces.has(`${group.peer}:${right.id}`) ? 1 : 0
            if (lp !== rp) return rp - lp
            return 0
          })
        const looseAll = (group.loose ?? []).map((session) => decorateSession(group, session))
        return {
          ...group,
          workspaces: keepAll
            ? workspaces.filter((workspace) => matches(workspace.title)).map((workspace) => ({ ...workspace, sessions: workspace.sessions }))
            : filteredWorkspaces,
          loose: looseAll.filter((session) => (keepAll || matches(session.title)) && keepSessionByFilter(session, session)),
        }
      }).filter((group) => matches(group.device?.name) || group.workspaces.length > 0 || group.loose.length > 0)

      const allPinnedSessions = []
      const allFavoriteSessions = []
      const seenPinnedIds = new Set()
      const seenFavKeys = new Set()
      for (const group of groups) {
        const collect = (session) => {
          const decorated = session.statusInfo ? session : decorateSession(group, session)
          const passesFilter = keepSessionByFilter(decorated, decorated)
            && (normalizedQuery === '' || matches(decorated.title))
          if (!passesFilter) return
          if (decorated.pinned && !seenPinnedIds.has(decorated.id) && !decorated.archived) {
            seenPinnedIds.add(decorated.id)
            allPinnedSessions.push({ group, session: decorated })
          }
          if (decorated.favorite && !decorated.archived && !seenFavKeys.has(`${group.peer}:${decorated.id}`)) {
            seenFavKeys.add(`${group.peer}:${decorated.id}`)
            allFavoriteSessions.push({ group, session: decorated })
          }
        }
        for (const workspace of group.workspaces ?? []) for (const session of workspace.sessions ?? []) collect(session)
        for (const session of group.loose ?? []) collect(session)
      }

      const renderStateDot = (statusInfo, archived) => {
        // Match native Rows.tsx: idle rows keep the 16px leading slot blank
        // (no grey dot). Only ongoing spinners, warning dots, error dots and
        // unread-completion reminders render a StateDot; archived rows are
        // greyed by their title colour alone.
        if (archived || statusInfo.state === 'idle') {
          return h('span', { className: 'dsb-leading', 'aria-hidden': true })
        }
        if (uiPrimitives?.StateDot) {
          return h('span', {
            className: 'dsb-leading',
            title: statusInfo.label ?? undefined,
            'aria-label': statusInfo.label ?? undefined,
          }, h(uiPrimitives.StateDot, { state: statusInfo.state }))
        }
        return h('span', { className: 'dsb-leading' },
          h('span', { className: 'dsb-dot', 'data-dot': statusInfo.dot, 'aria-hidden': true }))
      }

      const openWorkspaceMenu = (event, group, workspace, preferNative = false) => {
        if (preferNative && group.peer === 'local' && workspace.id !== '__loose') {
          const target = { kind: 'workspace', value: { workspaceId: workspace.id, path: workspace.path ?? '', displayTitle: workspace.title } }
          const cm = pluginCtx?.get?.('contextMenus')
          if (cm?.open) {
            event.preventDefault()
            event.stopPropagation()
            const rect = event.currentTarget.getBoundingClientRect()
            cm.open(target, { x: event.clientX || rect.left, y: event.clientY || rect.bottom })
            return
          }
        }
        // Always include our pin + new-session actions; for local workspaces
        // append the native menu's non-duplicate actions (Finder, archive all)
        // where helpful, or render our own clean modal-backed menu.
        openCustomMenuAtPoint(event, { kind: 'workspace', group, workspace })
      }

      // Only forward keyboard menu keys here; context-menu events are handled
      // on the outer row wrapper so the wrapper's onContextMenu never fires twice.
      const menuTriggerHandlers = (group, session, title) => {
        if (group.peer !== 'local' || session.archived || !menuBindings) return {}
        const bound = menuBindings.getTriggerProps(
          { kind: 'session', value: { sessionId: session.id, displayTitle: title } },
        )
        return {
          onKeyDownCapture: bound.onKeyDown,
        }
      }

      const renderRowMenuButton = (label, onActivate, icon) => h('button', {
        type: 'button',
        className: 'dsb-menu-btn',
        title: label,
        'aria-label': label,
        'aria-haspopup': 'menu',
        onPointerDown: (event) => event.stopPropagation(),
        onClick: (event) => { event.stopPropagation(); onActivate(event) },
        onKeyDown: (event) => event.stopPropagation(),
      }, icon ?? h(MoreGlyph))

      // Exactly one row owns the highlight (native `currentId` is a single id):
      //   · an explicitly opened REMOTE session (selectedKey not local:) wins;
      //   · otherwise the local session the native main view currently retains;
      //   · with no retained local session yet, the explicit pick is the fallback.
      // A stale `selectedKey = local:<old>` must never stay lit beside the row
      // the main view actually shows — that is what put two bars on screen.
      const remoteFocusKey = selectedKey !== '' && !selectedKey.startsWith('local:') ? selectedKey : ''
      const localFocusKey = currentSessionId !== ''
        ? `local:${currentSessionId}`
        : (selectedKey.startsWith('local:') ? selectedKey : '')
      const renderSessionRow = (group, workspace, session, keyPrefix, opened) => {
        const sessionKey = `${group.peer}:${session.id}`
        const selected = remoteFocusKey !== ''
          ? (group.peer !== 'local' && remoteFocusKey === sessionKey)
          : (group.peer === 'local' && localFocusKey === sessionKey)
        const title = session.title === '' ? t('untitledSession') : session.title
        const facts = session
        const statusInfo = session.statusInfo ?? { state: 'idle', tag: null, dot: 'idle' }
        const onMore = (event) => {
          if (group.peer === 'local') {
            event.preventDefault()
            const rect = event.currentTarget.getBoundingClientRect()
            const cm = pluginCtx?.get?.('contextMenus')
            if (cm?.open) { cm.open({ kind: 'session', value: { sessionId: session.id, displayTitle: title } }, { x: rect.left, y: rect.bottom }); return }
          }
          setCustomMenu({ kind: 'session', group, workspace, session, x: event.clientX || 32, y: event.clientY || rectSafeBottom(event) })
        }
        // Quick-toggle favorite button: hollow outline star (not favorited) vs
        // solid amber star (favorited). Always stays visible while favorited
        // and clickable with one tap in either state.
        const favLabel = session.favorite ? t('unfavorite') : t('favorite')
        const pinLabel = session.pinned ? t('unpin') : t('pin')
        const actionButton = (label, onClick, icon, pressed, optional = false) => h('button', {
          type: 'button',
          className: 'dsb-action-btn',
          title: label,
          'aria-label': `${label} ${title}`,
          'aria-pressed': pressed ? 'true' : 'false',
          'data-on': pressed ? 'true' : undefined,
          onPointerDown: (event) => event.stopPropagation(),
          onClick: (event) => { event.stopPropagation(); onClick(event) },
          onKeyDown: (event) => event.stopPropagation(),
        }, icon)

        return h('div', {
          key: `${keyPrefix}:${sessionKey}`,
          className: 'dsb-row-wrap dsb-session-wrap',
          'data-selected': selected ? 'true' : undefined,
          onContextMenu: (event) => {
            if (group.peer === 'local' && !session.archived) openNativeSessionMenu(event, session)
            else openCustomMenuAtPoint(event, { kind: 'session', group, workspace, session })
          },
        },
        // Order requested by user: 收藏(状态钮) -> 会话标题 -> 更多 / 归档 / 置顶
        // (标题左侧只在有运行/未读等状态时留状态圈槽位，否则不占视觉空白)。
        h('button', {
          type: 'button',
          className: 'dsb-hit dsb-session',
          tabIndex: opened === false ? -1 : 0,
          'data-selected': selected ? 'true' : undefined,
          'data-archived': session.archived ? 'true' : undefined,
          'data-running': session.running || statusInfo.state === 'ongoing' ? 'true' : undefined,
          onClick: () => openSession(group, workspace, session),
          onKeyDown: (event) => {
            if (event.defaultPrevented) return
            if (group.peer !== 'local' && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) {
              event.preventDefault()
              openCustomMenuAtPoint(event, { kind: 'session', group, workspace, session })
            } else if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              openSession(group, workspace, session)
            }
          },
          ...menuTriggerHandlers(group, session, title),
        },
        statusInfo.state !== 'idle' || session.archived ? renderStateDot(statusInfo, session.archived) : null,
        h('span', { className: 'dsb-session-title', title: title }, title),
        h('span', { className: 'dsb-meta' },
          h('span', { className: 'dsb-time' }, relativeTime(session.updatedAt, t)),
        ),
        ),
        h('span', { className: 'dsb-session-actions' },
          actionButton(favLabel, () => toggleFavorite(group.peer, session), h(StarGlyph, { filled: session.favorite, size: 14 }), session.favorite, false),
          actionButton(t('sessionMenu'), onMore, h(MoreGlyph, { size: 15 }), false, true),
          actionButton(session.archived ? t('unarchive') : t('archive'), () => {
            if (session.archived) return unarchiveSession(group, session)
            return archiveSession(group, session, { ...session, ...facts })
          }, h(ArchiveGlyph, { size: 14 }), false, true),
          actionButton(pinLabel, () => togglePinSession(group, session, { ...session, ...facts }).catch(() => {}), h(PinGlyph, { filled: session.pinned, size: 14 }), session.pinned, false),
        ),
        )
      }

      function rectSafeBottom(event) {
        return event.currentTarget?.getBoundingClientRect?.().bottom ?? 200
      }

      const renderSessionGroup = (group, workspace, sessions, key, opened, searching, previewCount = SIDEBAR_PREVIEW_LIMIT) => {
        if (!opened && !everOpenedRef.current.has(key)) return null
        if (opened) everOpenedRef.current.add(key)

        const showAll = searching || expandedSessions[key] === true
        let listed = sessions
        let hidden = 0
        if (!showAll) {
          let limit = Math.min(previewCount, sessions.length)
          const focusKey = group.peer === 'local' ? localFocusKey : remoteFocusKey
          const selectedSessionId = focusKey.startsWith(`${group.peer}:`) ? focusKey.slice(group.peer.length + 1) : ''
          for (let index = 0; index < sessions.length; index += 1) {
            const session = sessions[index]
            if (session.id === selectedSessionId) limit = Math.max(limit, index + 1)
            else if (index < SIDEBAR_PREVIEW_MAX && (session.running || session.statusInfo?.state === 'ongoing' || session.statusInfo?.state === 'warning')) limit = Math.max(limit, index + 1)
          }
          listed = sessions.slice(0, limit)
          hidden = sessions.length - listed.length
        }

        const children = []
        if (sessions.length === 0) {
          children.push(h('div', { key: `${key}:empty`, className: 'dsb-empty-session' }, t('sessionsEmpty')))
        }
        for (const session of listed) children.push(renderSessionRow(group, workspace, session, key, opened))
        if (hidden > 0) {
          children.push(h('button', {
            key: `${key}:more`,
            type: 'button',
            className: 'dsb-overflow',
            tabIndex: opened ? 0 : -1,
            onClick: (event) => {
              event.stopPropagation()
              setExpandedSessions((current) => ({ ...current, [key]: true }))
            },
          }, t('sessionsExpand', { n: hidden })))
        } else if (!searching && expandedSessions[key] === true && sessions.length > previewCount) {
          children.push(h('button', {
            key: `${key}:less`,
            type: 'button',
            className: 'dsb-overflow',
            tabIndex: opened ? 0 : -1,
            onClick: (event) => {
              event.stopPropagation()
              setExpandedSessions((current) => ({ ...current, [key]: false }))
            },
          }, t('sessionsCollapse')))
        }
        return h('div', {
          key: `${key}:sessions`,
          className: 'dsb-children',
          'data-open': opened ? 'true' : 'false',
          'aria-hidden': opened ? undefined : 'true',
          style: opened ? undefined : { visibility: 'hidden' },
        }, h('div', { className: 'dsb-children-inner' }, children))
      }

      const renderBand = (sectionId, label, icon, entries, previewCount = SIDEBAR_PREVIEW_LIMIT) => {
        if (entries.length === 0 && normalizedQuery === '') return null
        const bandOpen = collapsedSections[sectionId] !== true || normalizedQuery !== ''
        return h('div', { key: sectionId, style: { marginBottom: 2 } },
          h('div', {
            role: 'button',
            tabIndex: 0,
            'aria-expanded': bandOpen,
            className: 'dsb-section-band',
            onClick: () => setCollapsedSections((current) => ({ ...current, [sectionId]: bandOpen })),
            onKeyDown: (event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                setCollapsedSections((current) => ({ ...current, [sectionId]: bandOpen }))
              }
            },
          },
          h('span', { style: { width: 12, display: 'inline-flex', color: 'var(--dsw-alias-label-tertiary,#888)' }, 'aria-hidden': true }, h(ChevronGlyph, { open: bandOpen, size: 10 })),
          icon ? h('span', { style: { display: 'inline-flex' }, 'aria-hidden': true }, icon) : null,
          h('span', { className: 'dsb-section-band-label' }, label),
          ),
          h('div', {
            className: 'dsb-children',
            'data-open': bandOpen ? 'true' : 'false',
            style: bandOpen ? undefined : { visibility: 'hidden' },
          }, h('div', { className: 'dsb-children-inner', style: { borderLeft: 'none', marginLeft: 0, paddingLeft: 6 } },
            entries.map(({ group, session }) => {
              const ws = (group.workspaces ?? []).find((w) => (w.sessions ?? []).some((s) => s.id === session.id)) ?? { id: '__loose', title: t('ungrouped') }
              return renderSessionRow(group, ws, session, `band-${sectionId}`, bandOpen)
            }))),
          )
      }

      const renderWorkspaceEntry = (group, workspace, options = {}) => {
        const isLoose = workspace.id === '__loose'
        const key = options.rowKey ?? `${group.peer}:${workspace.id}`
        const searching = normalizedQuery !== ''
        const searchOpens = searching && workspace.sessions.length > 0
        const opened = options.opened ?? (openWorkspaces[key] === undefined ? (options.defaultOpen === true || searchOpens) : openWorkspaces[key] === true)
        const focusKey = group.peer === 'local' ? localFocusKey : remoteFocusKey
        const hasCurrent = focusKey !== '' && workspace.sessions.some((session) => `${group.peer}:${session.id}` === focusKey)
        const isPinnedWs = pinnedWorkspaces.has(key)
        const toggle = () => setOpenWorkspaces((current) => ({ ...current, [key]: !opened }))
        const out = [
          h('div', {
            key,
            className: 'dsb-row-wrap dsb-project',
            'data-open': opened ? 'true' : 'false',
            'data-current': hasCurrent ? 'true' : undefined,
            onContextMenu: (event) => openWorkspaceMenu(event, group, workspace),
          },
          h('button', {
            type: 'button',
            className: 'dsb-hit dsb-project',
            'aria-expanded': opened,
            onClick: toggle,
            onKeyDown: (event) => {
              if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggle() }
              else if (event.key === 'ArrowRight' && !opened) { event.preventDefault(); setOpenWorkspaces((c) => ({ ...c, [key]: true })) }
              else if (event.key === 'ArrowLeft' && opened) { event.preventDefault(); setOpenWorkspaces((c) => ({ ...c, [key]: false })) }
              else if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) { event.preventDefault(); openWorkspaceMenu(event, group, workspace) }
            },
          },
          h('span', { className: 'dsb-folder', 'aria-hidden': true }, h(FolderGlyph, { open: opened })),
          h('span', { className: 'dsb-chevron', 'aria-hidden': true }, h(ChevronGlyph, { open: opened })),
          isPinnedWs ? h('span', { className: 'dsb-pin-mark', 'aria-hidden': true }, h(PinGlyph, { filled: true })) : null,
          h('span', { className: 'dsb-project-title', title: workspace.path ?? workspace.title }, workspace.title),
          ),
          h('span', { className: 'dsb-ws-actions' },
            renderRowMenuButton(`${t('workspaceMenu')} ${workspace.title}`, (event) => openWorkspaceMenu(event, group, workspace)),
            h('button', {
              type: 'button',
              className: 'dsb-icon-button',
              title: t('newSession'),
              'aria-label': t('newSession'),
              onClick: (event) => { event.stopPropagation(); void createSession(group, isLoose ? { ...workspace, id: undefined } : workspace) },
            }, h(PlusGlyph)),
          ),
          ),
        ]
        const children = renderSessionGroup(group, workspace, workspace.sessions, key, opened, searching)
        if (children !== null) out.push(children)
        return out
      }

      const renderCustomMenu = () => {
        if (customMenu === null) return null
        const close = () => setCustomMenu(null)
        const item = (id, label, run, opts = {}) => ({ type: 'item', id, label, run, ...opts })
        const sep = (id) => ({ type: 'sep', id })
        let items = []
        if (customMenu.kind === 'session' || customMenu.kind === 'session-fallback') {
          const { group, workspace, session } = customMenu
          const facts = session.statusInfo ? session : { ...session, ...sessionFacts(group.peer, session) }
          items = [
            item('favorite', facts.favorite ? t('unfavorite') : t('favorite'), () => toggleFavorite(group.peer, session), { checked: facts.favorite }),
            item('pin', facts.pinned ? t('unpin') : t('pin'), () => void togglePinSession(group, session, facts).catch(() => {}), { disabled: facts.archived, checked: facts.pinned }),
            sep('s1'),
            item('rename', t('rename'), () => renameSessionDialog(group, session)),
            item('fork', t('fork'), () => void forkSession(group, session)),
            group.peer === 'local' ? item('read', facts.unread ? t('markRead') : t('markUnread'), () => void markReadToggle(session, facts)) : null,
            sep('s2'),
            facts.archived
              ? item('unarchive', t('unarchive'), () => void unarchiveSession(group, session))
              : item('archive', t('archive'), () => void archiveSession(group, session, facts), { afterContent: true }),
          ].filter(Boolean)
        } else if (customMenu.kind === 'workspace') {
          const { group, workspace } = customMenu
          const isLoose = workspace.id === '__loose'
          const pinned = pinnedWorkspaces.has(`${group.peer}:${workspace.id}`)
          items = [
            item('pin', pinned ? t('unpin') : t('pin'), () => togglePinnedWorkspace(group, workspace), { checked: pinned }),
            item('new', t('newSession'), () => void createSession(group, isLoose ? { ...workspace, id: undefined } : workspace)),
          ]
          if (!isLoose) {
            items.push(sep('s1'))
            if (workspace.path) {
              items.push(item('copyPath', t('copyPath'), async () => {
                try { await navigator.clipboard.writeText(workspace.path) } catch { /* ignore */ }
                showNotice(t('copied'))
              }))
              items.push(item('openInDsh', t('openLocal'), () => {
                if (group.peer === 'local') openWorkspaceInDsh(workspace.id)
                else pluginCtx?.layout?.selectPanel?.('device-bridge')
              }))
            }
            items.push(item('rename', t('rename'), () => setDialog({
              kind: 'prompt',
              title: t('renameWorkspaceTitle'),
              fieldLabel: t('fieldWorkspaceName'),
              value: workspace.title,
              confirmLabel: t('rename'),
              onSubmit: async (_req, title) => { await runPeerAction(group.peer, 'workspace-rename', { workspaceId: workspace.id, title }) },
            })))
            items.push(item('delete', t('deleteWorkspaceTitle'), () => setDialog({
              kind: 'confirm',
              title: t('deleteWorkspaceTitle'),
              description: t('deleteWorkspaceDesc', { name: workspace.title }),
              danger: true,
              confirmLabel: t('delete'),
              pendingText: t('deletePending'),
              run: async () => { await runPeerAction(group.peer, 'workspace-delete', { workspaceId: workspace.id }) },
            }), { danger: true, separatorBefore: true }))
          }
        }
        const maxW = 240
        const left = Math.max(8, Math.min(customMenu.x, window.innerWidth - maxW - 8))
        const top = Math.max(8, Math.min(customMenu.y, window.innerHeight - Math.min(480, items.length * 34 + 20) - 8))
        return h(React.Fragment, null,
          h('div', { className: 'dsb-menu-backdrop', onClick: close, onContextMenu: (event) => { event.preventDefault(); close() } }),
          h('div', { className: 'dsb-menu-pop', role: 'menu', style: { left, top } },
            items.map((entry) => {
              if (entry.type === 'sep') return h('div', { key: entry.id, className: 'dsb-menu-sep', role: 'separator' })
              return h('button', {
                key: entry.id,
                type: 'button',
                role: 'menuitem',
                className: 'dsb-menu-item',
                'data-danger': entry.danger ? 'true' : undefined,
                'data-checked': entry.checked ? 'true' : undefined,
                disabled: entry.disabled === true,
                style: entry.separatorBefore ? { marginTop: 4, borderTop: '1px solid var(--dsw-alias-border-l1,#e5e9f0)' } : undefined,
                onClick: () => { close(); entry.run() },
              }, entry.checked ? '✓ ' : '', entry.label)
            })),
        )
      }

      const renderViewMenu = () => {
        if (!viewMenuOpen || !uiPrimitives?.Menu) return null
        const { Menu } = uiPrimitives
        const rect = viewBtnRef.current?.getBoundingClientRect()
        const anchorPoint = rect ? { x: rect.left, y: rect.bottom + 4 } : { x: 12, y: 120 }
        const items = [
          { type: 'label', id: 'group-label', text: t('groupBy') },
          { id: 'group-device', label: t('groupByDevice') },
          { id: 'group-flat', label: t('groupByFlat') },
          { type: 'separator', id: 'sep-1' },
          { type: 'label', id: 'filter-label', text: t('filterBy') },
          { id: 'filter-all', label: t('filterAll') },
          { id: 'filter-pinned', label: t('filterPinned') },
          { id: 'filter-running', label: t('filterRunning') },
          { type: 'separator', id: 'sep-2' },
          { id: 'archived-hide', label: t('hideArchived') },
          { id: 'archived-show', label: t('showArchived') },
          { id: 'archived-only', label: t('archivedOnly') },
        ]
        const selectedIds = [
          groupMode === 'flat' ? 'group-flat' : 'group-device',
          `filter-${onlyFilter}`,
          `archived-${archivedFilter}`,
        ]
        return h(Menu, {
            open: true,
            anchor: null,
            anchorPoint,
            portal: true,
            items,
            selectedIds,
            selection: 'check',
            onSelect: (id) => {
              if (id === 'group-device') setGroupMode('device')
              else if (id === 'group-flat') setGroupMode('flat')
              else if (id.startsWith('filter-')) setOnlyFilter(id.slice(7))
              else if (id.startsWith('archived-')) setArchivedFilter(id.slice(9))
              setViewMenuOpen(false)
            },
            onClose: () => setViewMenuOpen(false),
          })
      }

      const hasActiveFilter = onlyFilter !== 'all' || archivedFilter !== 'hide' || groupMode !== 'device'

      const rootStyle = {
        display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0,
        color: 'var(--dsw-alias-label-primary, #1f2328)', fontSize: 12.5,
      }

      // Flat mode mirrors the native "单列表" option: no device/workspace grouping.
      const flatSessions = []
      const seenFlat = new Set()
      for (const group of visible) {
        const push = (session) => {
          const id = `${group.peer}:${session.id}`
          if (!seenFlat.has(id)) { seenFlat.add(id); flatSessions.push({ group, session }) }
        }
        for (const workspace of group.workspaces) for (const session of workspace.sessions) push(session)
        for (const session of group.loose) push(session)
      }
      flatSessions.sort((left, right) => {
        if (left.session.pinned !== right.session.pinned) return left.session.pinned ? -1 : 1
        return (right.session.updatedAt ?? 0) - (left.session.updatedAt ?? 0)
      })

      return h('div', { style: rootStyle },
        h('style', { key: 'dsb-style' }, SIDEBAR_CSS),
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 4, padding: '0 6px 6px' } },
          h('span', { className: 'dsb-section-label' }, t('workspaceSection')),
          h('span', { style: { flex: 1 } }),
          h('button', {
            ref: viewBtnRef,
            type: 'button', className: 'dsb-icon-button', title: t('viewOptions'), 'aria-label': t('viewOptions'),
            'aria-expanded': viewMenuOpen,
            style: hasActiveFilter ? { color: 'var(--dsw-alias-state-business-primary,#2f6fed)' } : undefined,
            onClick: () => setViewMenuOpen((value) => !value),
          }, h(SlidersGlyph)),
          h('button', {
            type: 'button', className: 'dsb-icon-button', title: t('search'), 'aria-label': t('search'),
            onClick: () => { setShowSearch((value) => !value); if (showSearch) setQuery('') },
          }, h(SearchGlyph)),
          h('button', {
            type: 'button', className: 'dsb-icon-button', title: t('addWorkspace'), 'aria-label': t('addWorkspace'),
            onClick: () => void addWorkspace(),
          }, h(PlusGlyph)),
        ),
        renderViewMenu(),
        showSearch ? h('div', { style: { padding: '0 6px 6px' } }, h('input', {
          style: { ...S.input, height: 28, fontSize: 12 },
          value: query,
          placeholder: t('searchPlaceholder'),
          onChange: (event) => setQuery(event.target.value),
          onKeyDown: (event) => { if (event.key === 'Escape') { setShowSearch(false); setQuery('') } },
          'data-modal-autofocus': true,
          autoFocus: true,
        })) : null,
        error === '' ? null : h('div', { style: { ...S.error, margin: '4px 6px 8px', fontSize: 11 } }, error),
        hint === '' ? null : h('div', {
          role: 'status',
          style: {
            margin: '0 6px 6px', padding: '4px 8px', fontSize: 11.5, lineHeight: '16px',
            borderRadius: 6, color: 'var(--dsw-alias-label-secondary, #5b6573)',
            background: 'var(--dsw-alias-bg-layer-2, rgba(128,128,128,.08))',
          },
        }, hint),
        groups.length === 0
          ? h('div', { style: { padding: '14px 10px', color: 'var(--dsw-alias-label-secondary, #5b6573)', fontSize: 12 } }, error === '' ? t('loadingWorkspaces') : '')
          : groupMode === 'flat'
            ? (flatSessions.length === 0
                ? h('div', { style: { padding: '14px 10px', fontSize: 12, color: 'var(--dsw-alias-label-secondary,#5b6573)' } }, t('noMatches'))
                : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 1 } },
                    flatSessions.slice(0, normalizedQuery !== '' || expandedSessions.__flat ? flatSessions.length : 40).map(({ group, session }) => renderSessionRow(group, { id: '__loose', title: '' }, session, 'flat', true)),
                    flatSessions.length > 40 && normalizedQuery === '' && !expandedSessions.__flat
                      ? h('button', { type: 'button', className: 'dsb-overflow', onClick: () => setExpandedSessions((c) => ({ ...c, __flat: true })) }, t('sessionsExpand', { n: flatSessions.length - 40 }))
                      : null))
            : (visible.length === 0 && allPinnedSessions.length === 0
              ? h('div', { style: { padding: '14px 10px', color: 'var(--dsw-alias-label-secondary, #5b6573)', fontSize: 12 } }, t('noMatches'))
              : h(React.Fragment, null,
                  renderBand('pinned', t('pinnedSection'), h(PinGlyph, { size: 12 }), allPinnedSessions),
                  visible.map((group) => {
                    const deviceKey = group.peer
                    const collapsed = collapsedDevices[deviceKey] === true
                    const peerInfo = status?.peers?.find((peer) => peer.id === group.peer)
                    const isPeerOnline = peerInfo ? peerInfo.online === true : group.device?.online !== false
                    const searching = normalizedQuery !== ''
                    const rows = []
                    for (const workspace of group.workspaces) {
                      rows.push(...renderWorkspaceEntry(group, workspace))
                    }
                    if (rows.length === 0 && group.loose.length === 0) {
                      rows.push(h('div', {
                        key: `${deviceKey}:empty`,
                        style: { padding: '8px 6px 10px 20px', fontSize: 12, color: 'var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary, #5b6573))' },
                      }, group.error === '' ? t('emptyWorkspaces') : (isPeerOnline ? t('reconnectingPeer') : t('offline'))))
                    }
                    if (group.loose.length > 0) {
                      // Do not pass `sessions` on the loose object: renderWorkspaceEntry
                      // builds the child list from `workspace.sessions`, and `loose`
                      // sessions also appear in allPinnedSessions / allFavoriteSessions.
                      rows.push(...renderWorkspaceEntry(group, { id: '__loose', title: t('ungrouped'), sessions: group.loose }, { rowKey: `${group.peer}:__loose` }))
                    }
                    return h('div', { key: deviceKey, className: 'dsb-device' },
                      h('div', {
                        role: 'button',
                        tabIndex: 0,
                        'aria-expanded': !collapsed,
                        className: 'dsb-device-row',
                        onClick: () => setCollapsedDevices((current) => ({ ...current, [deviceKey]: !collapsed })),
                        onKeyDown: (event) => {
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault()
                            setCollapsedDevices((current) => ({ ...current, [deviceKey]: !collapsed }))
                          }
                        },
                      },
                      h('span', { style: { color: 'var(--dsw-alias-label-secondary, #5b6573)', width: 11, display: 'inline-flex' } }, h(ChevronGlyph, { open: !collapsed })),
                      h('span', { style: { color: 'var(--dsw-alias-label-primary,var(--dsw-alias-label-secondary,#5b6573))', display: 'inline-flex', flex: '0 0 auto', width: 16, justifyContent: 'center' } },
                        h(PlatformGlyph, { platform: group.peer === 'local' ? (status?.device?.platform ?? '') : (peerInfo?.platform ?? group.device?.platform ?? ''), size: 14 }),
                      ),
                      h('span', { style: { fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 } }, group.device?.name ?? t('unknown')),
                      group.peer === 'local'
                        ? h('span', { style: { fontSize: 11, fontWeight: 500, color: '#16a34a', flex: '0 0 auto', marginLeft: 4 } }, t('local'))
                        : h(ConnectionBadge, { mode: peerInfo?.activeTransport ?? 'unknown', latencyMs: peerInfo?.latencyMs, online: isPeerOnline, t }),
                      h('span', { style: { flex: 1, minWidth: 4 } }),
                      group.peer !== 'local' && isPeerOnline && peerInfo?.latencyMs !== undefined && peerInfo?.latencyMs !== null
                        ? h('span', { style: { fontSize: 10.5, color: 'var(--dsw-alias-label-tertiary,#8b949e)', fontVariantNumeric: 'tabular-nums', flex: '0 0 auto' } }, `${Math.round(peerInfo.latencyMs)} ms`)
                        : null,
                      h('button', {
                        type: 'button', className: 'dsb-icon-button', title: t('newSession'), 'aria-label': t('newSession'),
                        onClick: (event) => {
                          event.stopPropagation()
                          const first = group.workspaces[0]
                          if (first !== undefined) void createSession(group, first)
                        },
                        onKeyDown: (event) => event.stopPropagation(),
                      }, h(PlusGlyph)),
                      ),
                      collapsed ? null : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 1 } }, rows),
                    )
                  }),
                )),
        h('div', { style: { borderTop: '1px solid var(--dsw-alias-border-l1, #d8dee6)', marginTop: 8, paddingTop: 6 } },
          h('button', {
            type: 'button',
            onClick: () => {
              bridgeUi.requestPair()
              pluginCtx?.layout?.selectPanel?.('device-bridge')
            },
            style: {
              appearance: 'none', border: 'none', background: 'transparent', color: 'var(--dsw-alias-label-secondary, #5b6573)',
              display: 'flex', alignItems: 'center', gap: 7, width: '100%', height: 30, padding: '0 8px',
              borderRadius: 6, cursor: 'pointer', fontSize: 12,
            },
          }, h(PlusGlyph), t('addDevice')),
        ),
        renderCustomMenu(),
        h(RemoteSessionOverlayHost, { t }),
        dialog?.kind === 'prompt'
          ? h(PromptDialog, { key: `${dialog.title}-${dialog.value}`, request: dialog, t, onClose: () => setDialog(null), onSubmit: (req, value) => req.onSubmit(req, value) })
          : dialog?.kind === 'confirm'
            ? h(ConfirmDialog, { request: dialog, t, onClose: () => setDialog(null) })
            : null,
        notice === null ? null : h('div', { className: 'dsb-notice', role: 'status' },
          h('span', null, notice.text),
          notice.action
            ? (() => {
                const undo = notice.action
                return h('button', {
                  type: 'button',
                  className: 'dsb-menu-item',
                  style: { width: 'auto', minHeight: 24, padding: '0 8px', color: 'var(--dsw-alias-state-business-primary,#2f6fed)', fontWeight: 600 },
                  onClick: async (event) => {
                    event.stopPropagation()
                    setNotice(null)
                    try { await undo.run() } catch { /* runPeerAction already surfaces errors */ }
                  },
                }, undo.label)
              })()
            : null,
        ),
      )
    }


    /**
     * Slot-supervision guard: DSH's single-slot owner ABANDONS (abdicates) any
     * `sidebar.workspaces` entry that throws during render, silently falling
     * back to the native WorkspaceBrowser for the rest of the page session.
     * Containing render errors inside this boundary keeps the plugin mounted
     * and prints the real stack instead of silently losing the fused tree.
     */
    class SidebarErrorBoundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { error: null, retryKey: 0 }
      }
      static getDerivedStateFromError(error) { return { error } }
      componentDidCatch(error, info) {
        console.error('[dsh-device-bridge] SidebarBridge render crashed (contained, not abdicated):', error?.stack ?? error, info?.componentStack ?? '')
      }
      render() {
        if (this.state.error !== null) {
          return h('div', { style: { padding: '10px 8px', fontSize: 12, color: T.err } },
            h('div', null, '跨设备工作区渲染出错（已保护，不会退回原生列表）：'),
            h('div', { style: { marginTop: 4, fontSize: 11, whiteSpace: 'pre-wrap', wordBreak: 'break-word' } }, String(this.state.error?.message ?? this.state.error)),
            h('button', {
              type: 'button',
              style: { marginTop: 8, fontSize: 12, cursor: 'pointer', padding: '4px 8px' },
              onClick: () => this.setState((s) => ({ error: null, retryKey: s.retryKey + 1 })),
            }, '重试'),
          )
        }
        return h(SidebarBridgeInner, { ...this.props, key: this.state.retryKey })
      }
    }

    function SidebarBridge(props) {
      return h(SidebarErrorBoundary, props)
    }

    /**
     * Locate the main content panel (the whole column right of the sidebar).
     * The remote view paints its own native-looking session header (title row +
     * 「对话」 tab) for the remote session, so it covers that panel completely —
     * the native header otherwise shows the still-selected LOCAL session.
     * The sidebar stays untouched and clickable.
     */
    function computeContentRegion() {
      if (typeof document === 'undefined' || typeof window === 'undefined') return null
      const mainPanelEl = document.querySelector('div[class*="_mainPanel"]')
      if (mainPanelEl !== null) {
        const mr = mainPanelEl.getBoundingClientRect()
        if (mr.width > 300 && mr.height > 300) {
          return {
            left: Math.round(mr.left), top: Math.round(mr.top),
            width: Math.round(mr.width), height: Math.round(mr.height),
          }
        }
      }
      // Prefer an existing conversation view tablist's bottom edge.
      const tabLists = [...document.querySelectorAll('[role="tablist"]')].filter((el) => {
        const r = el.getBoundingClientRect()
        const text = el.textContent ?? ''
        return r.left > 180 && r.top < 220 && r.height > 10 && r.height < 80 && (text.includes('对话') || text.includes('Chat') || text.includes('轨迹'))
      })
      let top = 128
      let left = 272
      let right = window.innerWidth
      let bottom = window.innerHeight
      if (tabLists.length > 0) {
        const r = tabLists[0].getBoundingClientRect()
        top = Math.round(r.bottom)
      } else {
        // Fallback: find header element at top of main content area
        const mainEl = document.querySelector('div[class*="_mainPanel"]')
        if (mainEl) {
          const mr = mainEl.getBoundingClientRect()
          left = Math.round(mr.left)
          right = Math.round(mr.right)
          const hdr = mainEl.querySelector('header')
          if (hdr) top = Math.round(hdr.getBoundingClientRect().bottom)
          else top = Math.round(mr.top) + 96
        }
      }
      // Also measure sidebar right edge dynamically so overlay never covers sidebar regardless of sidebar width.
      const sidebarEl = document.querySelector('nav, aside, [class*="_sidebarCol"], [class*="_sidebar"]')
      if (sidebarEl) {
        const sr = sidebarEl.getBoundingClientRect()
        if (sr.left < 50 && sr.width > 100 && sr.width < 600) left = Math.round(sr.right)
      }
      return { left, top, width: Math.max(200, right - left), height: Math.max(200, bottom - top) }
    }

    function RemoteSessionOverlayHost({ t }) {
      const [active, setActive] = useState(bridgeUi.activeRemoteSession)
      const [rect, setRect] = useState(() => computeContentRegion())

      useEffect(() => bridgeUi.subscribe((event) => {
        if (event.type === 'remote-session') {
          setActive(bridgeUi.activeRemoteSession)
          if (bridgeUi.activeRemoteSession !== null) setRect(computeContentRegion())
        }
      }), [])

      useEffect(() => {
        const update = () => { if (bridgeUi.activeRemoteSession !== null) setRect(computeContentRegion()) }
        const timer = setInterval(update, 500)
        window.addEventListener('resize', update)
        return () => { clearInterval(timer); window.removeEventListener('resize', update) }
      }, [])

      // Close overlay if user clicks outside our remote content region on interactive controls:
      // - native top tabs other than "对话" (参谋长 / 轨迹 / 数据库)
      // - left sidebar "新会话" / "插件" / other global nav or ANY local session row
      // - native top-right menus
      useEffect(() => {
        if (active === null || typeof document === 'undefined') return undefined
        const onDocClick = (ev) => {
          const targetEl = ev.target
          if (!targetEl || typeof targetEl.closest !== 'function') return
          if (targetEl.closest('[data-dsb-remote-overlay]')) return
          // Clicking a sidebar row: let openSession run; local sessions close it, remote sessions open that new session.
          if (targetEl.closest('.dsb-session-wrap')) return
          // Clicking native conversation tab "对话"/"Chat" just switches tab without closing; any other tab closes.
          const tabBtn = targetEl.closest('[role="tab"]')
          if (tabBtn !== null) {
            const label = (tabBtn.textContent ?? '').trim()
            if (!/^(对话|Chat)$/.test(label)) bridgeUi.closeRemoteSession()
            return
          }
          // Clicking any other sidebar / header button (新会话, 插件, 更多, 标题栏按钮) closes remote overlay.
          if (targetEl.closest('button, [role="button"], a')) {
            bridgeUi.closeRemoteSession()
          }
        }
        document.addEventListener('click', onDocClick, true)
        return () => document.removeEventListener('click', onDocClick, true)
      }, [active])

      if (active === null || rect === null || ReactDOM === null) return null
      return ReactDOM.createPortal(
        h(RemoteViewBoundary, { onClose: () => bridgeUi.closeRemoteSession() },
          h(RemoteNativeSessionView, { target: active, rect, t })),
        document.body)
    }

    /**
     * Contains a rendering failure inside the remote session view so it can
     * never bubble up to the sidebar's slot-error boundary and take the sidebar
     * down with it.
     */
    class RemoteViewBoundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { error: null }
      }
      static getDerivedStateFromError(error) { return { error } }
      componentDidCatch(error, info) {
        console.error('[dsh-device-bridge] remote session view crashed:', error?.stack ?? error, info?.componentStack ?? '')
      }
      render() {
        if (this.state.error === null) return this.props.children
        return h('div', {
          'data-dsb-remote-overlay': 'true',
          style: {
            position: 'fixed', inset: 0, zIndex: 61, background: 'var(--dsw-alias-bg-base, #fff)',
            color: 'var(--dsw-alias-label-primary)', padding: 24, fontSize: 13, overflow: 'auto',
          },
        },
          h('div', { style: { fontWeight: 600, marginBottom: 8 } }, '远端会话视图渲染出错'),
          h('pre', { style: { whiteSpace: 'pre-wrap', fontSize: 12, color: 'var(--dsw-alias-label-secondary)' } },
            String(this.state.error?.message ?? this.state.error)),
          h('button', {
            type: 'button', onClick: () => this.props.onClose?.(),
            style: {
              marginTop: 12, padding: '4px 10px', borderRadius: 6,
              border: '1px solid var(--dsw-alias-border-l3)', background: 'transparent',
              color: 'inherit', cursor: 'pointer', fontSize: 12,
            },
          }, '返回本机会话'))
      }
    }

    // ---------------------------------------------------------------------
    // Remote session view (native-parity surface)
    // ---------------------------------------------------------------------

    /** Labels for the shared MarkdownText renderer (same shape the native chat passes). */
    const REMOTE_MD_LABELS = {
      code: {
        copyLabel: '复制',
        copiedLabel: '已复制',
        toolbarLabels: { codeLabel: '代码', wrapLabel: '自动换行', unwrapLabel: '取消换行' },
      },
      footnotes: '脚注',
    }

    /** TextShimmer without the host's shimmer token → plain fallback. */
    function RemoteShimmer({ text }) {
      const Shimmer = uiPrimitives?.TextShimmer
      return Shimmer === undefined ? h('span', null, text) : h(Shimmer, { active: true }, text)
    }

    /** Native-looking reasoning row (DisclosureRow + compact MarkdownText, like the real chat). */
    function RemoteThinkingRow({ text, running }) {
      const [open, setOpen] = useState(false)
      const oneLine = String(text ?? '').replace(/\s+/g, ' ').trim()
      const summary = oneLine.length > 96 ? `${oneLine.slice(0, 96)}…` : oneLine
      const Disclosure = uiPrimitives?.DisclosureRow
      if (Disclosure === undefined) {
        return h('div', { style: { fontSize: 13, color: 'var(--dsw-alias-label-tertiary)', padding: '2px 0' } }, `思考 · ${summary}`)
      }
      const body = open
        ? (uiPrimitives.MarkdownText !== undefined
            ? h(uiPrimitives.MarkdownText, { text: String(text ?? ''), streaming: running === true, labels: REMOTE_MD_LABELS, variant: 'compact' })
            : h('div', { style: { whiteSpace: 'pre-wrap' } }, text))
        : null
      return h('div', { style: { display: 'flex', flexDirection: 'column' } },
        h(Disclosure, {
          icon: uiPrimitives.IconThinkOutlineRegular === undefined ? null : h(uiPrimitives.IconThinkOutlineRegular, { size: 14 }),
          title: '思考',
          running: running === true,
          open,
          expandable: true,
          expandOnRowClick: true,
          onToggle: () => setOpen((v) => !v),
          collapsedContent: h('span', {
            style: {
              marginLeft: 8, fontSize: 13, color: 'var(--dsw-alias-label-tertiary)',
              overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
            },
          }, summary),
        }, open ? h('div', {
          style: {
            padding: '4px 0 4px 22px', minWidth: 0,
            color: 'var(--dsw-alias-label-secondary)', fontSize: 12.5, lineHeight: 1.7,
          },
        }, body) : null))
    }

    /** Native-looking tool row: single-line DisclosureRow with an expandable input/output block. */
    function RemoteToolRow({ text, detail, running }) {
      const [open, setOpen] = useState(false)
      const Disclosure = uiPrimitives?.DisclosureRow
      if (Disclosure === undefined) {
        return h('div', { style: { fontSize: 13, color: 'var(--dsw-alias-label-tertiary)', padding: '2px 0' } }, text)
      }
      return h(Disclosure, {
        icon: uiPrimitives.IconTerminalOutlineRegular === undefined ? null : h(uiPrimitives.IconTerminalOutlineRegular, { size: 14 }),
        title: text,
        running: running === true,
        open,
        expandable: true,
        expandOnRowClick: true,
        onToggle: () => setOpen((v) => !v),
      }, open ? h('pre', {
        style: {
          margin: '4px 0 8px 22px', padding: '8px 12px', borderRadius: 8, fontSize: 12, lineHeight: 1.55,
          background: 'var(--dsw-alias-bg-layer-1, rgba(128,128,128,.08))',
          color: 'var(--dsw-alias-label-secondary)', whiteSpace: 'pre-wrap', wordBreak: 'break-word',
          maxHeight: 320, overflowY: 'auto', fontFamily: 'var(--dsw-font-family-code, ui-monospace, monospace)',
        },
      }, String(detail ?? '').slice(0, 4000)) : null)
    }

    /** Format elapsed ms like the native Turn process label: 1分0秒 / 2分 / 1小时2分3秒. */
    function formatRemoteDuration(ms) {
      const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000))
      const hours = Math.floor(total / 3600)
      const minutes = Math.floor(total / 60) % 60
      const seconds = total % 60
      let out = ''
      if (hours > 0) out += `${hours}小时`
      if (total >= 60) out += `${minutes}分`
      out += `${seconds}秒`
      return out
    }

    /** Native-style folded process header: 「已完成，用时 1分0秒 ⌄」 with a hairline rule below. */
    function RemoteTurnProcessBar({ label, open, onToggle, expandable }) {
      return h('button', {
        type: 'button',
        disabled: expandable !== true,
        'aria-expanded': expandable === true ? open : undefined,
        onClick: () => { if (expandable === true) onToggle() },
        style: {
          boxSizing: 'border-box', display: 'flex', alignItems: 'center', width: '100%', minWidth: 0,
          height: 33, padding: '0 0 8px', border: 'none', borderBottom: '0.5px solid var(--dsw-alias-border-l2)',
          background: 'none', color: 'var(--dsw-alias-label-tertiary)', font: 'inherit',
          fontSize: 'var(--dsh-content-font-size, 14px)', cursor: expandable === true ? 'pointer' : 'default',
          textAlign: 'left', flex: '0 0 auto',
        },
      },
        h('span', { style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', lineHeight: '24px' } }, label),
        expandable === true
          ? h('svg', {
            width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true',
            style: { flex: 'none', marginLeft: 4, transition: 'transform 100ms ease', transform: open ? 'rotate(180deg)' : 'none' },
          }, h('path', { d: 'M4 6l4 4 4-4', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round', strokeLinejoin: 'round' }))
          : null)
    }

    /** Native-style user bubble (uses the host UserMessageBubble surface when available). */
    function RemoteUserMessage({ text, images }) {
      const content = images > 0 ? `[${images} 张图片]\n${text}` : text
      const Bubble = uiPrimitives?.UserMessageBubble
      if (Bubble !== undefined) return h(Bubble, null, content)
      return h('div', {
        style: {
          maxWidth: '100%', background: 'var(--dsw-specific-bubble)', borderRadius: 'var(--dsw-radius-xl)',
          padding: '10px 16px', fontSize: 'var(--dsh-content-font-size, 14px)',
          lineHeight: 'calc(22px + var(--dsh-content-font-delta, 0px))',
          color: 'var(--dsw-alias-label-primary)', whiteSpace: 'pre-wrap', wordBreak: 'break-word',
        },
      }, content)
    }

    /** Assistant markdown rendered with the host's own MarkdownText renderer. */
    function RemoteAssistantText({ text, streaming }) {
      const Markdown = uiPrimitives?.MarkdownText
      if (Markdown !== undefined) {
        return h('div', {
          style: {
            fontSize: 'var(--dsh-content-font-size, 14px)',
            lineHeight: 'calc(24px + var(--dsh-content-font-delta, 0px))',
            color: 'var(--dsw-alias-label-primary)',
          },
        }, h(Markdown, { text: String(text ?? ''), streaming: streaming === true, labels: REMOTE_MD_LABELS }))
      }
      return h('div', { style: { whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 'var(--dsh-content-font-size, 14px)', lineHeight: 1.7 } }, text)
    }

    /** Right-hand floating session panel card, mirroring the native 「环境」 section (narrow card at top-right). */
    function RemoteSessionPanel({ session, target, running }) {
      const cwd = String(session?.cwd ?? '')
      const parts = cwd.split(/[\\/]+/).filter(Boolean)
      const folderName = parts.length > 0 ? parts[parts.length - 1] : cwd
      const parentPath = parts.length > 1 ? cwd.slice(0, Math.max(0, cwd.length - folderName.length)).replace(/[\\/]+$/, '') : ''
      const queue = Array.isArray(session?.state?.queue) ? session.state.queue : []
      const [copied, setCopied] = useState(false)
      const copyCwd = () => {
        try {
          void navigator.clipboard?.writeText(cwd)
          setCopied(true)
          setTimeout(() => setCopied(false), 1500)
        } catch { /* clipboard unavailable */ }
      }
      const titleStyle = { color: 'var(--dsw-alias-label-secondary)', font: 'var(--dsw-font-xxs-12)', fontWeight: 500 }
      const FolderIcon = uiPrimitives?.IconFolderCloseRegular
      const CopyIcon = uiPrimitives?.IconCopyOutlineRegular
      return h('aside', {
        'data-dsb-remote-panel': 'true',
        style: {
          position: 'absolute', top: 12, right: 8, width: 300, maxHeight: 'calc(100% - 24px)',
          boxSizing: 'border-box', overflowY: 'auto', overflowX: 'hidden', padding: '6px 8px',
          borderRadius: 'var(--dsw-radius-lg, 16px)',
          color: 'var(--dsw-alias-label-primary)',
          background: 'var(--dsw-alias-bg-layer-1, #fff)',
          boxShadow: 'var(--dsw-elevation-panel, 0 8px 28px rgba(0,0,0,.12))',
          zIndex: 2,
        },
      },
        // 「环境」 section? The remote session's workspace is named in target.workspaceTitle; show it as one row.
        h('section', { style: { position: 'relative', padding: '4px 0 6px' } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, minHeight: 24, padding: '0 6px' } },
            h('h2', { style: { display: 'flex', alignItems: 'center', minWidth: 0, margin: 0 } },
              h('span', { style: titleStyle }, '环境'),
            ),
          ),
          h('div', { 'data-session-panel-row': '', 'data-session-panel-project': '', style: { position: 'relative', display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, minHeight: 28, padding: '0 6px', borderRadius: 'var(--dsw-radius-sm, 8px)', color: 'var(--dsw-alias-label-primary)', font: 'var(--dsw-font-xs-13, 13px/20px inherit)' } },
            h('span', { 'data-row-part': 'body', style: { display: 'flex', flex: '1 1 auto', alignItems: 'center', gap: 8, minWidth: 0, height: 28 } },
              h('span', { 'data-row-part': 'icon', 'aria-hidden': 'true', style: { display: 'inline-flex', flex: 'none', alignItems: 'center', justifyContent: 'center', width: 16, height: 16, color: 'var(--dsw-alias-label-primary)' } },
                FolderIcon === undefined ? h('span', null, '📁') : h(FolderIcon, { size: 16 })),
              h('span', { 'data-row-part': 'content', title: cwd, style: { display: 'flex', flex: '1 1 auto', minWidth: 0, overflow: 'hidden', whiteSpace: 'nowrap', alignItems: 'baseline' } },
                h('span', { style: { flex: '0 1 auto', minWidth: 0, maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis' } }, folderName || '—'),
                parentPath !== ''
                  ? h('span', { style: { flex: '1 1 0', minWidth: '5em', overflow: 'hidden', textOverflow: 'ellipsis', color: 'var(--dsw-alias-label-tertiary)' } }, ` · ${parentPath}`)
                  : null,
              ),
            ),
            h('button', {
              type: 'button', onClick: copyCwd, title: '复制目录',
              style: {
                appearance: 'none', border: 'none', background: 'transparent', cursor: 'pointer',
                display: 'inline-flex', alignItems: 'center', gap: 4, flex: 'none',
                color: 'var(--dsw-alias-label-secondary)', fontSize: 12, padding: '2px 4px', borderRadius: 6,
              },
            },
              CopyIcon === undefined ? null : h(CopyIcon, { size: 14 }),
              h('span', null, copied ? '已复制' : '复制')),
          ),
          h('div', { style: { padding: '0 6px 2px 30px', fontSize: 12, lineHeight: '17px', color: 'var(--dsw-alias-label-tertiary)' } },
            `远端目录 · ${target.peerName}`),
          running || queue.length > 0
            ? h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, padding: '4px 6px', minHeight: 24, fontSize: 12, color: 'var(--dsw-alias-label-tertiary)' } },
              h('span', { style: { width: 6, height: 6, borderRadius: 999, background: running ? 'var(--dsw-alias-state-business-primary)' : 'var(--dsw-alias-label-tertiary)' } }),
              h('span', null, running ? '运行中' : '空闲'),
              queue.length > 0 ? h('span', null, `· ${queue.length} 条排队`) : null)
            : null,
        ),
        // Remote device row: a compact non-section footer inside the same floating card.
        h('section', { style: { position: 'relative', padding: '4px 0 6px', marginTop: 2, borderTop: '0.5px solid var(--dsw-alias-border-l2)' } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, minHeight: 24, padding: '0 6px' } },
            h('h2', { style: { display: 'flex', alignItems: 'center', minWidth: 0, margin: 0 } },
              h('span', { style: titleStyle }, '远端电脑'),
            ),
          ),
          h('div', { 'data-session-panel-row': '', style: { position: 'relative', display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, minHeight: 28, padding: '0 6px', borderRadius: 'var(--dsw-radius-sm, 8px)', color: 'var(--dsw-alias-label-primary)', font: 'var(--dsw-font-xs-13, 13px/20px inherit)' } },
            h('span', { 'data-row-part': 'body', style: { display: 'flex', flex: '1 1 auto', alignItems: 'center', gap: 8, minWidth: 0, height: 28 } },
              h('span', { 'data-row-part': 'content', style: { flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, target.peerName),
            ),
            h('span', { style: { flex: 'none', fontSize: 11.5, color: 'var(--dsw-alias-label-tertiary)' } }, 'P2P / 对端'),
          ),
        ),
      )
    }

    /**
     * Remote composer: the native conversation input bar rebuilt for a peer
     * session. It borrows the host's own visual grammar — a 28px pill card,
     * the round 「+」 affordance, muted model / permission chips that open a
     * menu card, and the blue primary circle which turns into a stop square
     * while the remote turn is running. All state changes go through the
     * bridge API (local host or encrypted peer RPC) so it behaves the same
     * against GoodLuck as it does against this computer.
     */
    function RemoteComposer(props) {
      const {
        session, target, running, queue, sending, draft, setDraft, send,
        modelDisplayName, modelDirectory, currentModelId, currentProviderId, currentEffortId, currentEffortName, efforts,
        permissionOptions, currentPermission, permissionDisplayName, permissionRisk, permissionFromCatalog,
        onError, reload,
      } = props
      const [menu, setMenu] = useState(null) // null | 'model' | 'permission' | 'plan'
      const [modelQuery, setModelQuery] = useState('')
      const [busy, setBusy] = useState('')
      const [pendingPermission, setPendingPermission] = useState(null) // risk-gate candidate
      const [confirmation, setConfirmation] = useState({ acknowledged: false })
      const [stopping, setStopping] = useState(false)
      const rootRef = useRef(null)
      const textareaRef = useRef(null)

      useEffect(() => {
        if (menu === null) return undefined
        const onKey = (e) => { if (e.key === 'Escape') { setMenu(null); setPendingPermission(null) } }
        document.addEventListener('keydown', onKey)
        return () => document.removeEventListener('keydown', onKey)
      }, [menu])

      useEffect(() => {
        if (!running) setStopping(false)
      }, [running])

      // The draft textarea grows with its content like a native composer.
      useEffect(() => {
        const el = textareaRef.current
        if (el === null) return
        el.style.height = 'auto'
        el.style.height = `${Math.min(200, Math.max(36, el.scrollHeight))}px`
      }, [draft])

      const chat = async (endpoint, body, timeoutMs = 30_000) => api(endpoint, { peer: target.peer, sessionId: target.id, ...body }, timeoutMs)

      const chooseModel = async (provider, model, reasoningEffort) => {
        if (busy !== '') return
        setBusy('model')
        try {
          const result = await chat('session/model', { provider, model, ...(reasoningEffort ? { reasoningEffort } : {}) })
          if (result?.ok === false) throw new Error(result.error ?? '模型切换失败')
          setMenu(null)
          await reload()
        } catch (failure) {
          onError(String(failure?.message ?? failure))
        } finally {
          setBusy('')
        }
      }

      const chooseEffort = async (effort) => {
        if (busy !== '' || currentProviderId === '' || currentModelId === '') { setMenu(null); return }
        await chooseModel(currentProviderId, currentModelId, effort === '__default__' ? undefined : effort)
      }

      const applyPermission = async (value) => {
        if (busy !== '') return
        setBusy('permission')
        try {
          const result = await chat('session/permission', { preset: value })
          if (result?.ok === false) throw new Error(result.error ?? '权限预设切换失败')
          setMenu(null)
          setPendingPermission(null)
          await reload()
        } catch (failure) {
          onError(String(failure?.message ?? failure))
        } finally {
          setBusy('')
        }
      }

      const requestPermission = (value) => {
        if (value === currentPermission) { setMenu(null); return }
        if (permissionRisk(value)) { setPendingPermission(value); setConfirmation({ acknowledged: false }); return }
        void applyPermission(value)
      }

      const stop = async () => {
        if (stopping) return
        setStopping(true)
        try {
          const result = await chat('session/stop', {}, 20_000)
          if (result?.ok === false) throw new Error(result.error ?? '停止失败')
          await reload()
        } catch (failure) {
          onError(String(failure?.message ?? failure))
          setStopping(false)
        }
      }

      // Native composer primary slot: while the turn runs it is the stop button
      // (regardless of the draft; Enter still queues the typed message). When
      // idle it is the send arrow, disabled while there is nothing to send.
      const isStop = running || stopping
      const sendDisabled = isStop ? stopping : (draft.trim() === '' || sending)
      const sendOrStop = () => {
        if (isStop) { void stop(); return }
        if (draft.trim() !== '') void send()
      }
      const accent = 'var(--dsw-alias-state-business-primary, #2f6fed)'
      const captionColor = 'var(--dsw-alias-label-caption, var(--dsw-alias-label-tertiary))'
      const secondary = 'var(--dsw-alias-label-secondary)'

      // Native composer chip chrome (ModelSelect.module.css .trigger / PermissionSelect .trigger)
      const chipStyle = (active) => ({
        display: 'inline-flex', alignItems: 'center', gap: 4, minWidth: 0, maxWidth: 360, height: 28,
        padding: '0 4px 0 8px', border: 'none', borderRadius: 'var(--dsw-radius-sm, 8px)', outline: 'none',
        background: active ? 'var(--dsw-alias-interactive-bg-hover)' : 'transparent',
        color: secondary, fontSize: 13, lineHeight: '20px', fontWeight: 400,
        cursor: busy !== '' ? 'progress' : 'pointer', flex: '0 1 auto',
      })
      const menuRowStyle = (active) => ({
        display: 'flex', alignItems: 'center', gap: 8, width: '100%', minHeight: 34, padding: '5px 7px',
        border: 'none', borderRadius: 8, background: active ? 'var(--dsw-alias-interactive-bg-hover)' : 'transparent',
        color: 'var(--dsw-alias-label-primary)', font: 'inherit', fontSize: 13, lineHeight: '20px', textAlign: 'left', cursor: 'pointer',
        boxSizing: 'border-box',
      })

      const renderMenuCard = (title, children, width = 300) => h('div', {
        role: 'menu',
        'aria-label': title,
        'data-dsb-composer-menu': title,
        style: {
          position: 'absolute', bottom: 0, ...(menu === 'permission' ? { left: 0 } : { right: 0 }),
          boxSizing: 'border-box', width: `min(${width}px, calc(100vw - 24px))`, maxWidth: 'calc(100vw - 24px)',
          maxHeight: 'min(380px, 60vh)', overflowY: 'auto', overflowX: 'hidden', padding: 4,
          borderRadius: 'var(--dsw-radius-lg, 16px)', border: '0.5px solid var(--dsw-alias-border-l2)',
          background: 'var(--dsw-alias-bg-layer-1, #fff)', boxShadow: 'var(--dsw-elevation-prominent)',
          color: 'var(--dsw-alias-label-primary)', scrollbarWidth: 'thin',
        },
      },
        h('div', { role: 'presentation', style: { padding: '6px 7px 4px', fontSize: 12, lineHeight: '18px', color: 'var(--dsw-alias-label-tertiary)' } }, title),
        children,
      )

      const icon = (name, fallback, size = 14) => {
        const component = uiPrimitives?.[name]
        return component === undefined ? h('span', { style: { fontSize: 11, lineHeight: '16px' } }, fallback) : h(component, { size })
      }

      // ── Model pane: list providers + models; a second level lists efforts ──
      const renderModelMenu = () => {
        if (menu === 'model') {
          const allGroups = modelDirectory.filter((g) => Array.isArray(g.models) && g.models.length > 0)
          const groups = modelQuery.trim() === ''
            ? allGroups
            : allGroups
              .map((g) => ({ ...g, models: g.models.filter((m) => `${m.name} ${m.id} ${g.name}`.toLowerCase().includes(modelQuery.trim().toLowerCase())) }))
              .filter((g) => g.models.length > 0)
          if (allGroups.length === 0) {
            return renderMenuCard('模型', h('div', { style: { padding: '8px 7px', fontSize: 12, color: 'var(--dsw-alias-label-tertiary)' } }, '暂无可用模型'),
              h('div', { style: { padding: '2px 7px 6px' } }, h('button', {
                type: 'button', onClick: () => void reload(),
                style: { border: 'none', background: 'transparent', color: accent, fontSize: 12, cursor: 'pointer', padding: 0 },
              }, '重新加载')))
          }
          const children = []
          if (efforts.length > 0) {
            children.push(h('button', {
              key: 'effort-drill', type: 'button', role: 'menuitem', 'aria-haspopup': 'menu',
              onMouseDown: (e) => e.preventDefault(), onClick: () => setMenu('effort'), style: menuRowStyle(false),
            },
              h('span', { style: { display: 'inline-flex', width: 16, flex: 'none', justifyContent: 'center', color: secondary } }, icon('IconDataOutlineRegular', '◉', 14)),
              h('span', { style: { flex: '1 1 auto', minWidth: 0, display: 'flex', flexDirection: 'column' } },
                h('span', null, '推理等级'),
                h('span', { style: { fontSize: 11.5, lineHeight: '16px', color: 'var(--dsw-alias-label-tertiary)' } }, currentEffortName !== '' ? currentEffortName : 'Default')),
              h('span', { style: { display: 'inline-flex', flex: 'none', color: captionColor } }, icon('IconChevronRightOutlineRegular', '›', 12))))
            children.push(h('div', { key: 'model-sep', role: 'presentation', style: { height: '0.5px', background: 'var(--dsw-alias-border-l2)', margin: '3px 4px' } }))
          }
          if (allGroups.length > 4) {
            children.push(h('div', { key: 'model-search', style: { display: 'flex', alignItems: 'center', gap: 6, padding: '4px 7px', borderBottom: '0.5px solid var(--dsw-alias-border-l2)', marginBottom: 2 } },
              h('input', {
                type: 'text', value: modelQuery, placeholder: '搜索模型…', autoFocus: true,
                onChange: (e) => setModelQuery(e.target.value),
                style: { flex: '1 1 auto', minWidth: 0, border: 'none', outline: 'none', background: 'transparent', color: 'var(--dsw-alias-label-primary)', fontSize: 12, lineHeight: '20px', font: 'inherit' },
              })))
          }
          if (modelQuery.trim() !== '' && groups.length === 0) {
            children.push(h('div', { key: 'model-empty', role: 'presentation', style: { padding: '8px 7px', fontSize: 12, color: 'var(--dsw-alias-label-tertiary)' } }, '没有匹配的模型。'))
          }
          for (const group of groups) {
            children.push(h('div', {
              key: `g:${group.id}`, role: 'presentation',
              style: { padding: '6px 7px 2px', fontSize: 11.5, lineHeight: '16px', color: 'var(--dsw-alias-label-tertiary)', fontWeight: 500 },
            }, group.id === 'deepseek-account' ? 'DeepSeek 账号' : group.name))
            for (const model of group.models) {
              const isCurrent = model.id === currentModelId && (currentProviderId === '' || group.id === currentProviderId)
              children.push(h('button', {
                key: `m:${group.id}:${model.id}`, type: 'button', role: 'menuitemradio', 'aria-checked': isCurrent,
                onMouseDown: (e) => e.preventDefault(),
                onClick: () => { void chooseModel(group.id, model.id, model.id === currentModelId ? (currentEffortId || undefined) : undefined) },
                style: menuRowStyle(false),
              },
                h('span', { style: { display: 'inline-flex', width: 16, flex: 'none', justifyContent: 'center', color: accent } }, isCurrent ? icon('IconCheckOutlineRegular', '✓', 14) : null),
                h('span', { style: { flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, model.name),
                model.badge && typeof model.badge.text === 'string'
                  ? h('span', { style: { flex: 'none', fontSize: 10.5, color: 'var(--dsw-alias-label-tertiary)' } }, model.badge.text)
                  : null,
              ))
            }
          }
          return renderMenuCard('选择模型', children)
        }
        if (menu === 'effort') {
          const children = [
            h('button', {
              key: 'e:default', type: 'button', role: 'menuitemradio', 'aria-checked': currentEffortId === '' || currentEffortId === '__default__',
              onMouseDown: (e) => e.preventDefault(), onClick: () => void chooseEffort('__default__'), style: menuRowStyle(false),
            }, h('span', { style: { display: 'inline-flex', width: 16, justifyContent: 'center', color: accent } }, (currentEffortId === '' ? icon('IconCheckOutlineRegular', '✓', 14) : null)),
              h('span', { style: { flex: '1 1 auto' } }, 'Default')),
            ...efforts.map((effort) => h('button', {
              key: `e:${effort.id}`, type: 'button', role: 'menuitemradio', 'aria-checked': effort.id === currentEffortId,
              onMouseDown: (e) => e.preventDefault(), onClick: () => void chooseEffort(effort.id), style: menuRowStyle(false),
            }, h('span', { style: { display: 'inline-flex', width: 16, justifyContent: 'center', color: accent } }, effort.id === currentEffortId ? icon('IconCheckOutlineRegular', '✓', 14) : null),
              h('span', { style: { flex: '1 1 auto', minWidth: 0, display: 'flex', flexDirection: 'column' } },
                h('span', null, effort.name),
                typeof effort.description === 'string' && effort.description !== ''
                  ? h('span', { style: { fontSize: 11.5, lineHeight: '16px', color: 'var(--dsw-alias-label-tertiary)', whiteSpace: 'normal' } }, effort.description)
                  : null))),
          ]
          return renderMenuCard('推理等级', children, 280)
        }
        return null
      }

      // ── Permission pane: catalog options; risky presets open a confirm gate ──
      const renderPermissionMenu = () => {
        if (menu !== 'permission') return null
        if (pendingPermission !== null) {
          const isAuto = pendingPermission === 'auto'
          const title = isAuto ? '确认启用自动审查（实验）？' : '确认启用完全权限？'
          const description = isAuto
            ? '自动审查不使用沙箱。每次原生工具调用和 PTC 内层调用前，都会由与当前 agent 相同的模型进行审查；审查拒绝的调用由你批准或拒绝。此功能仍属实验性，可能误放行或误拒绝，并会消耗额外 token。'
            : '启用完全权限后，智能体将减少确认步骤，并且可以直接执行更多操作，包括敏感操作、文件修改或外部命令。仅建议在你信任当前任务时使用。'
          return renderMenuCard(title, h('div', { role: 'document', style: { padding: '2px 7px 8px', display: 'flex', flexDirection: 'column', gap: 10 } },
            h('div', { style: { fontSize: 12.5, lineHeight: '19px', color: 'var(--dsw-alias-label-secondary)', whiteSpace: 'normal' } }, description),
            h('label', { style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, lineHeight: '18px', cursor: 'pointer' } },
              h('input', { type: 'checkbox', checked: confirmation.acknowledged, onChange: (e) => setConfirmation({ acknowledged: e.target.checked }) }),
              h('span', null, '我已了解这些风险，并愿意继续')),
            h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 8 } },
              h('button', { type: 'button', onClick: () => setPendingPermission(null), style: { height: 30, padding: '0 12px', borderRadius: 8, border: '0.5px solid var(--dsw-alias-border-l3)', background: 'transparent', color: 'var(--dsw-alias-label-primary)', fontSize: 12.5, cursor: 'pointer' } }, '取消'),
              h('button', {
                type: 'button', disabled: !confirmation.acknowledged || busy !== '',
                onClick: () => void applyPermission(pendingPermission),
                style: { height: 30, padding: '0 12px', borderRadius: 8, border: 'none', background: accent, color: 'var(--dsw-alias-label-on-color, #fff)', fontSize: 12.5, cursor: confirmation.acknowledged ? 'pointer' : 'default', opacity: confirmation.acknowledged ? 1 : 0.45 },
              }, busy !== '' ? '切换中…' : (isAuto ? '启用自动审查' : '启用完全权限')),
            )), 320)
        }
        const options = permissionOptions.length > 0
          ? permissionOptions
          : [{ value: currentPermission || 'workspace-write', name: currentPermission || '工作区内修改' }]
        const glyphOf = (value) => {
          if (value === 'read-only') return 'PermissionIconReadOnlyRegular'
          if (value === 'workspace-write') return 'PermissionIconWorkspaceWriteRegular'
          if (value === 'danger-full-access') return 'PermissionIconFullAccessRegular'
          if (value === 'auto') return 'PermissionIconAutoReviewRegular'
          return undefined
        }
        return renderMenuCard('访问模式', options.map((option) => {
          const active = option.value === currentPermission
          const glyph = glyphOf(option.value)
          return h('button', {
            key: `p:${option.value}`, type: 'button', role: 'menuitemradio', 'aria-checked': active, disabled: busy !== '',
            onMouseDown: (e) => e.preventDefault(), onClick: () => requestPermission(option.value),
            style: { ...menuRowStyle(false), alignItems: 'flex-start', opacity: busy !== '' ? 0.6 : 1 },
          },
            h('span', { style: { display: 'inline-flex', width: 16, height: 20, flex: 'none', alignItems: 'center', justifyContent: 'center', color: active ? accent : secondary } },
              glyph !== undefined && uiPrimitives?.[glyph] !== undefined ? h(uiPrimitives[glyph], { size: 16 }) : null),
            h('span', { style: { flex: '1 1 auto', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 } },
              h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: active ? 500 : 400 } },
                h('span', null, permissionLabelOf(option)),
                option.value === 'auto' ? h('span', { style: { fontSize: 10, lineHeight: '14px', fontWeight: 500, letterSpacing: '.2px', color: 'var(--dsw-alias-label-tertiary)' } }, 'EXP') : null),
              permissionDescriptionOf(option) !== ''
                ? h('span', { style: { fontSize: 11.5, lineHeight: '16px', color: 'var(--dsw-alias-label-tertiary)', whiteSpace: 'normal' } }, permissionDescriptionOf(option))
                : null),
            h('span', { style: { display: 'inline-flex', width: 16, height: 20, flex: 'none', alignItems: 'center', justifyContent: 'center', color: accent } }, active ? icon('IconCheckOutlineRegular', '✓', 14) : null))
        }), 320)
      }

      // Trigger glyph for the current permission preset (same artwork the desktop chip uses).
      const permissionGlyphName = (value) => {
        if (value === 'read-only') return 'PermissionIconReadOnlyRegular'
        if (value === 'workspace-write') return 'PermissionIconWorkspaceWriteRegular'
        if (value === 'danger-full-access') return 'PermissionIconFullAccessRegular'
        if (value === 'auto') return 'PermissionIconAutoReviewRegular'
        return undefined
      }
      const permissionPermissionGlyph = (value) => {
        const name = permissionGlyphName(value)
        if (name === undefined || uiPrimitives?.[name] === undefined) return null
        return h('span', { style: { display: 'inline-flex', flex: 'none', alignItems: 'center', justifyContent: 'center', width: 16, height: 16 }, 'aria-hidden': true }, h(uiPrimitives[name], { size: 16 }))
      }
      const showModelChip = modelDisplayName !== ''
      const showPermissionChip = permissionDisplayName !== '' && permissionOptions.length > 0
      const menuOpen = menu === 'model' || menu === 'effort' || menu === 'permission'

      return h('div', { ref: rootRef, style: { flex: '0 0 auto', padding: '0 8px 8px', position: 'relative' } },
        h('div', { style: { maxWidth: 'calc(var(--dsh-chat-content-width, 760px) + 32px)', margin: '0 auto', position: 'relative' } },
          queue.length > 0
            ? h('div', {
              style: {
                display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6, padding: '4px 10px',
                borderRadius: 10, background: 'var(--dsw-alias-interactive-bg-hover)',
                fontSize: 12, color: secondary,
              },
            }, `${queue.length} 条排队消息`)
            : null,
          h('div', {
            'data-composer-card': '',
            style: {
              boxSizing: 'border-box', display: 'flex', flexDirection: 'column', gap: 12, width: '100%',
              paddingTop: 8, position: 'relative',
              borderRadius: 'var(--dsw-radius-panel, 28px)',
              background: 'var(--dsw-specific-input-major, var(--dsw-alias-bg-layer-1, #fff))',
              boxShadow: 'var(--dsw-elevation-soft, 0 2px 12px rgba(0,0,0,.05))',
              fontSize: 'var(--dsh-content-font-size, 14px)', lineHeight: 'calc(24px + var(--dsh-content-font-delta, 0px))',
            },
          },
            // Menus are anchored to the card's top-left bottom edge: model sits above its chip,
            // permission sits above the card's left side. Both render inside the overlay.
            menuOpen
              ? h('div', {
                style: { position: 'absolute', bottom: '100%', left: menu === 'permission' ? 44 : 'auto', right: menu === 'permission' ? 'auto' : 40, zIndex: 5, width: 0 },
              }, renderModelMenu(), renderPermissionMenu())
              : null,
            h('textarea', {
              ref: textareaRef,
              value: draft,
              onChange: (e) => setDraft(e.target.value),
              onKeyDown: (e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent?.isComposing) {
                  e.preventDefault()
                  if (draft.trim() !== '') void send()
                }
              },
              placeholder: `给 ${target.peerName} 上的这个会话发消息…`,
              rows: 1,
              style: {
                width: '100%', boxSizing: 'border-box', border: 'none', outline: 'none', resize: 'none', background: 'transparent',
                color: 'var(--dsw-alias-label-primary)', caretColor: accent,
                font: 'inherit', lineHeight: 'inherit', minHeight: 36, maxHeight: 200, padding: '4px 8px 0 14px',
                opacity: running && busy !== '' ? 0.7 : 1,
              },
            }),
            h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, padding: '4px 8px 8px', minWidth: 0 } },
              // left tools: 「+」 chip and the permission mode chip
              h('div', { style: { display: 'flex', alignItems: 'center', gap: 4, minWidth: 0, flexWrap: 'wrap' } },
                h('button', {
                  type: 'button', 'aria-label': '添加', title: '添加',
                  style: {
                    display: 'grid', placeItems: 'center', flex: 'none', width: 28, height: 28, border: 'none', borderRadius: 999,
                    background: 'transparent', color: 'var(--dsw-alias-label-secondary)', cursor: 'pointer',
                  },
                  onMouseEnter: (e) => { e.currentTarget.style.background = 'var(--dsw-alias-interactive-bg-hover)' },
                  onMouseLeave: (e) => { e.currentTarget.style.background = 'transparent' },
                }, icon('IconPlusOutlineMedium', '+', 14)),
                showPermissionChip
                  ? h('button', {
                    type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': menu === 'permission',
                    'aria-label': `访问模式，当前：${permissionDisplayName}`,
                    title: `访问模式，当前：${permissionDisplayName}`,
                    'data-dsb-permission-chip': '',
                    disabled: busy !== '',
                    onClick: () => { setPendingPermission(null); setMenu(menu === 'permission' ? null : 'permission') },
                    style: { ...chipStyle(menu === 'permission'), padding: '0 4px 0 8px', maxWidth: 'min(240px, 42vw)' },
                  },
                    permissionPermissionGlyph(currentPermission),
                    h('span', { style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, permissionDisplayName),
                    h('span', { style: { display: 'inline-flex', flex: 'none', color: captionColor, transition: 'transform 120ms ease', transform: menu === 'permission' ? 'rotate(180deg)' : 'none' } }, icon('IconChevronDownOutlineRegular', '▾', 12)),
                  )
                  : null,
              ),
              // right controls: model chip + reasoning level + primary send/stop
              h('div', { style: { display: 'flex', alignItems: 'center', gap: 4, minWidth: 0, marginLeft: 'auto', flex: '0 1 auto' } },
                showModelChip
                  ? h('button', {
                    type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': menu === 'model' || menu === 'effort',
                    'aria-label': currentEffortName !== '' ? `选择模型，当前 ${modelDisplayName}，推理等级 ${currentEffortName}` : `选择模型，当前 ${modelDisplayName}`,
                    title: currentEffortName !== '' ? `${modelDisplayName} · ${currentEffortName}` : modelDisplayName,
                    'data-dsb-model-chip': '',
                    disabled: busy !== '',
                    onClick: () => {
                      if (menu === 'model' || menu === 'effort') { setMenu(null); return }
                      setModelQuery('')
                      setMenu('model')
                    },
                    style: { ...chipStyle(menu === 'model' || menu === 'effort'), padding: '0 4px 0 8px' },
                  },
                    h('span', { style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flexShrink: 0 } }, modelDisplayName),
                    currentEffortName !== ''
                      ? h('span', { style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: captionColor, flexShrink: 1000 } }, currentEffortName)
                      : null,
                    busy === 'model'
                      ? h('span', { style: { display: 'inline-flex', flex: 'none', marginLeft: 2 }, className: 'dsb-spin' }, icon('IconDataOutlineRegular', '…', 12))
                      : h('span', { style: { display: 'inline-flex', flex: 'none', color: captionColor, transition: 'transform 120ms ease', transform: menu === 'model' || menu === 'effort' ? 'rotate(180deg)' : 'none' } }, icon('IconChevronDownOutlineRegular', '▾', 12)),
                  )
                  : null,
                h('button', {
                  type: 'button',
                  disabled: sendDisabled,
                  onClick: sendOrStop,
                  'aria-label': isStop ? '停止' : '发送',
                  title: isStop ? '停止' : '发送',
                  'data-dsb-send-button': isStop ? 'stop' : 'send',
                  style: {
                    display: 'grid', placeItems: 'center', flex: 'none', width: 32, height: 32, border: 'none', borderRadius: 999,
                    background: 'var(--dsw-alias-button-info-fill)', color: 'var(--dsw-alias-label-on-color)',
                    cursor: sendDisabled ? 'default' : 'pointer',
                    opacity: sendDisabled ? 0.4 : (stopping ? 0.6 : 1), transition: 'background-color 100ms ease',
                  },
                  onMouseEnter: (e) => { if (!sendDisabled) e.currentTarget.style.background = 'var(--dsw-alias-button-info-hover)' },
                  onMouseLeave: (e) => { e.currentTarget.style.background = 'var(--dsw-alias-button-info-fill)' },
                }, isStop
                  ? h('span', { style: { display: 'inline-flex', transform: 'scale(1.5)' } }, uiPrimitives?.IconStopFillMedium !== undefined ? h(uiPrimitives.IconStopFillMedium, { size: 16 }) : '■')
                  : h('svg', { viewBox: '0 0 16 16', width: 16, height: 16, 'aria-hidden': 'true' },
                    h('path', { d: 'M8.3125 0.980183C8.66767 1.0531 8.97902 1.20418 9.2627 1.43233C9.48724 1.61297 9.73029 1.85793 9.97949 2.10714L14.707 6.83468L13.293 8.24874L9 3.95577V15.0417H7V3.95577L2.70703 8.24874L1.29297 6.83468L6.02051 2.10714C6.26971 1.85793 6.51277 1.61297 6.7373 1.43233C6.97662 1.23986 7.28445 1.04402 7.6875 0.980183C7.8973 0.947006 8.1031 0.95516 8.3125 0.980183Z', fill: 'currentColor' }))),
              ),
            ),
          ),
        ),
        // click-away backdrop for the two dropdown menus (rendered above the card, below the menu)
        menuOpen
          ? h('div', {
            'aria-hidden': true,
            onClick: () => { setMenu(null); setPendingPermission(null) },
            style: { position: 'fixed', inset: 0, zIndex: 4, background: 'transparent' },
          })
          : null,
      )
    }

    // Last snapshot per remote session, kept for the lifetime of the page: switching
    // back (or reopening) renders the cached conversation immediately, then refreshes
    // in the background. Wiped on reload — the cache is memory only.
    const remoteSessionCache = new Map()
    const REMOTE_SESSION_CACHE_MAX = 12

    function RemoteNativeSessionView({ target, rect, t }) {
      const [session, setSession] = useState(null)
      const [loading, setLoading] = useState(true)
      const [error, setError] = useState('')
      const [draft, setDraft] = useState('')
      const [sending, setSending] = useState(false)
      const [showPanel, setShowPanel] = useState(true)
      // 「原生页面」 tab: the peer's own DSH Web UI in an iframe, served by the
      // bridge's local proxy over the encrypted P2P tunnel.
      // DEFAULT: the native page — opening a remote session lands here and
      // loads its native DSH Web UI automatically; the recreated 「对话」 is one
      // click away on its tab.
      const [nativeView, setNativeView] = useState(true)
      const [nativeUrl, setNativeUrl] = useState('')
      const [nativeBusy, setNativeBusy] = useState(false)
      const [nativeError, setNativeError] = useState('')
      const [openTurns, setOpenTurns] = useState({})
      const scrollRef = useRef(null)
      const stickBottomRef = useRef(true)
      const key = `${target.peer}:${target.id}`
      const keyRef = useRef(key)
      keyRef.current = key

      const load = useCallback(async (initial = false) => {
        if (initial) setLoading(true)
        try {
          const data = await api(`session?peer=${encodeURIComponent(target.peer)}&id=${encodeURIComponent(target.id)}&max=100`, undefined, 35_000)
          // The reader may have switched sessions while this request was in flight.
          if (keyRef.current !== key) return
          remoteSessionCache.set(key, data)
          if (remoteSessionCache.size > REMOTE_SESSION_CACHE_MAX) {
            remoteSessionCache.delete(remoteSessionCache.keys().next().value)
          }
          setSession(data)
          setError('')
        } catch (failure) {
          if (keyRef.current !== key) return
          setError(String(failure?.message ?? failure))
        } finally {
          if (initial && keyRef.current === key) setLoading(false)
        }
      }, [key])

      useEffect(() => {
        setDraft('')
        setOpenTurns({})
        setNativeView(true)
        setNativeUrl('')
        setNativeError('')
        setNativeBusy(false)
        stickBottomRef.current = true
        const cached = remoteSessionCache.get(key)
        // Stale-while-revalidate: show the last snapshot instantly instead of
        // flashing 「正在连接远端会话…」 on every switch; only a first-ever open
        // (nothing cached yet) waits for the round trip.
        if (cached !== undefined) {
          setSession(cached)
          setLoading(false)
          setError('')
          void load(false)
        } else {
          setSession(null)
          setLoading(true)
          void load(true)
        }
        const timer = setInterval(() => void load(false), 4500)
        return () => clearInterval(timer)
      }, [load, key])

      useEffect(() => {
        const el = scrollRef.current
        if (el !== null && stickBottomRef.current) el.scrollTop = el.scrollHeight
      }, [session?.items?.length, session?.messages?.length, openTurns])

      const openNative = useCallback(async () => {
        setNativeView(true)
        if (nativeUrl !== '' || nativeBusy) return
        setNativeBusy(true)
        setNativeError('')
        try {
          const result = await api('web/native', { peer: target.peer, sessionId: target.id }, 30_000)
          if (keyRef.current !== key) return
          if (String(result?.url ?? '') === '') throw new Error('远端没有返回原生页面地址')
          // The iframe must be same-site with THIS page or the DSH auth cookie
          // (SameSite=Strict) is not sent in the third-party iframe context and
          // the page stays blank after its 401. Proxy answers on 127.0.0.1;
          // follow the hostname this page itself was opened with (localhost /
          // 127.0.0.1) — only the port differs.
          let nativeHref = String(result.url ?? '')
          try {
            const probe = new URL(nativeHref)
            const pageHost = window.location.hostname
            if ((pageHost === 'localhost' || pageHost === '127.0.0.1') && probe.hostname !== pageHost) {
              probe.hostname = pageHost
              nativeHref = probe.href
            }
          } catch { /* keep the returned URL */ }
          setNativeUrl(nativeHref)
        } catch (failure) {
          if (keyRef.current !== key) return
          setNativeError(String(failure?.message ?? failure))
        } finally {
          if (keyRef.current === key) setNativeBusy(false)
        }
      }, [key, nativeUrl, nativeBusy, target.peer, target.id, target.sessionId, target.title])

      // Auto-load the default native page: the tab is already selected, so fill
      // the iframe without requiring a second click. The guard triple keeps
      // this from looping (busy set synchronously, error blocked, missing URL
      // is turned into an error above).
      useEffect(() => {
        if (nativeView && nativeUrl === '' && !nativeBusy && nativeError === '') void openNative()
      }, [nativeView, nativeUrl, nativeBusy, nativeError, openNative])

      const send = async () => {
        const text = draft.trim()
        if (text === '' || sending) return
        setSending(true)
        stickBottomRef.current = true
        try {
          await api('session/prompt', { peer: target.peer, sessionId: target.id, text, mode: 'queue' }, 90_000)
          setDraft('')
          setTimeout(() => void load(false), 1000)
        } catch (failure) {
          setError(String(failure?.message ?? failure))
        } finally {
          setSending(false)
        }
      }

      // Prefer rich items (thinking / tools / clean user text). Fall back to legacy messages if peer not yet updated.
      const stripTagsClient = (txt) => String(txt ?? '')
        .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, '')
        .replace(/<engram_[a-z_]*>[\s\S]*?<\/engram_[a-z_]*>/gi, '')
        .replace(/<available_skills>[\s\S]*?<\/available_skills>/gi, '')
        .replace(/<\/?current_user_request>/gi, '')
        .trim()
      const rawItems = (Array.isArray(session?.items) && session.items.length > 0
        ? session.items
        : (session?.messages ?? []).map((m) => ({ id: m.id, kind: m.role === 'user' ? 'user' : 'assistant', text: m.text, time: m.time })))
        .map((item) => ({ ...item, text: stripTagsClient(item.text) }))
        .filter((item) => item.kind !== 'user' || item.text !== '')
      const running = session?.state?.running === true
      const queue = Array.isArray(session?.state?.queue) ? session.state.queue : []
      const title = String(session?.title ?? target.title ?? '远端会话')
      const turns = Array.isArray(session?.turns) ? session.turns : []
      const turnByNumber = new Map(turns.map((s) => [s.turn, s]))
      const maxTurn = turns.reduce((m, s) => Math.max(m, Number(s.turn) || 0), 0)
      const lastItem = rawItems.length > 0 ? rawItems[rawItems.length - 1] : null

      // ---- Group items into turns (native Turn fold model) ----
      // A user message is its own row. Items carrying `turn` group together; the
      // turn's last assistant text is its answer (kept visible), everything else
      // (thinking, tool calls, interim narration) is process content folded under
      // 「已完成，用时 X」 for finished turns.
      const groups = []
      for (const item of rawItems) {
        if (item.kind === 'user' || typeof item.turn !== 'number') {
          groups.push({ kind: item.kind === 'user' ? 'user' : 'plain', key: String(item.id), item, items: [item] })
          continue
        }
        const last = groups[groups.length - 1]
        if (last !== undefined && last.kind === 'turn' && last.turn === item.turn) last.items.push(item)
        else groups.push({ kind: 'turn', key: `turn-${item.turn}`, turn: item.turn, items: [item] })
      }

      const renderItem = (m, isLastRunning) => {
        const k = String(m.id)
        if (m.kind === 'thinking') return h(RemoteThinkingRow, { key: k, text: m.text, running: isLastRunning === true })
        if (m.kind === 'tool') return h(RemoteToolRow, { key: k, text: m.text, detail: `${m.args ?? ''}\n${m.result ?? ''}`, running: false })
        if (m.kind === 'assistant') return h('div', { key: k }, h(RemoteAssistantText, { text: m.text, streaming: isLastRunning === true }))
        return null
      }

      const turnElements = []
      for (const g of groups) {
        if (g.kind === 'user') {
          turnElements.push(h('div', { key: g.key, style: { display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 6, marginTop: 12 } },
            h('div', { style: { display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 8, minWidth: 0, maxWidth: 'min(calc(var(--dsh-chat-content-width, 748px) * 0.702), 82%)' } },
              h(RemoteUserMessage, { text: g.item.text, images: g.item.images ?? 0 }))))
          continue
        }
        if (g.kind === 'plain') {
          turnElements.push(h('div', { key: g.key, style: { margin: '4px 0 12px' } }, renderItem(g.item, false)))
          continue
        }
        const span = turnByNumber.get(g.turn) ?? { turn: g.turn, startedAt: null, endedAt: null, reason: '' }
        const turnRunning = running && g.turn === maxTurn && (span.endedAt == null)
        // Last assistant text of the turn = the answer kept outside the fold.
        let answerIdx = -1
        for (let i = g.items.length - 1; i >= 0; i -= 1) {
          if (g.items[i].kind === 'assistant' && String(g.items[i].text ?? '').trim() !== '') { answerIdx = i; break }
        }
        const answer = answerIdx >= 0 ? g.items[answerIdx] : null
        const processItems = g.items.filter((_, i) => i !== answerIdx)
        const hasProcess = processItems.length > 0
        const open = turnRunning || openTurns[g.turn] === true
        const durationMs = span.startedAt != null && span.endedAt != null ? span.endedAt - span.startedAt : null
        const label = turnRunning
          ? (span.startedAt != null ? null : '正在处理')
          : (span.reason === 'aborted' || span.reason === 'interrupted' ? '已停止' : span.reason === 'error' ? '处理失败' : (durationMs != null ? `已完成，用时 ${formatRemoteDuration(Math.max(1000, durationMs))}` : '已完成'))
        const toggle = () => setOpenTurns((cur) => ({ ...cur, [g.turn]: cur[g.turn] !== true }))
        const children = []
        if (hasProcess && !turnRunning && label !== null) {
          children.push(h(RemoteTurnProcessBar, { key: `${g.key}-bar`, label, open, onToggle: toggle, expandable: true }))
        }
        if (open) {
          for (const m of processItems) children.push(renderItem(m, turnRunning && m === lastItem))
        }
        if (answer !== null) {
          children.push(h('div', { key: `${g.key}-answer`, style: { paddingTop: hasProcess && !turnRunning ? 12 : 4 } },
            renderItem(answer, turnRunning && answer === lastItem)))
        }
        if (turnRunning && label === null) {
          const startedAt = span.startedAt ?? Date.now()
          children.push(h(RemoteRunningStatus, { key: `${g.key}-running`, startedAt }))
        }
        turnElements.push(h('div', { key: g.key, style: { display: 'flex', flexDirection: 'column', gap: 4 } }, children))
      }

      // ---- Composer: native card + model chip + permission chip + send/stop ----
      // State for the two dropdown menus and an in-flight action. One shared
      // menu surface sits inside the overlay so it is never clipped by the
      // conversation scroller; a backdrop click closes whichever menu is open.
      const markdownModel = session?.modelSelection ?? null
      const modelDirectory = Array.isArray(session?.modelGroups) ? session.modelGroups : []
      const currentModelId = markdownModel?.model ?? String(session?.model ?? '')
      const currentProviderId = markdownModel?.provider ?? ''
      const currentModelEntry = (() => {
        for (const group of modelDirectory) {
          if (markdownModel !== null && group.id !== currentProviderId) continue
          const hit = (group.models ?? []).find((m) => m.id === currentModelId)
          if (hit !== undefined) return { group, model: hit }
        }
        return null
      })()
      const modelDisplayName = currentModelEntry?.model?.name ?? currentModelId
      const efforts = Array.isArray(currentModelEntry?.model?.reasoning) ? currentModelEntry.model.reasoning.efforts : []
      const currentEffortId = markdownModel?.reasoningEffort ?? currentModelEntry?.model?.reasoning?.defaultEffort ?? ''
      const currentEffortName = efforts.find((e) => e.id === currentEffortId)?.name ?? currentEffortId
      const permissionOptions = Array.isArray(session?.permissionOptions) ? session.permissionOptions : []
      const currentPermission = session?.permissions?.currentValue ?? ''
      // Built-in presets carry product labels in the desktop UI even when the
      // host catalog reports their machine key as the display name. Custom
      // presets configured by the user keep the host's own name / description.
      const PERMISSION_FIXED = {
        'read-only': { label: '仅可查看', description: '只能读取工作区内容；任何写入或命令执行都需要批准。' },
        'workspace-write': { label: '工作区内修改', description: '可在工作区及允许的临时目录内写入；超出范围的操作需要批准。' },
        'danger-full-access': { label: '完全权限', description: '不设沙箱，也不弹出批准提示，可直接执行敏感操作。' },
        auto: { label: '自动审查', description: '无沙箱运行；每次工具调用前由同一模型进行实验性审查。' },
        custom: { label: '自定义', description: '当前沙箱与批准策略组合不属于任何预设。' },
      }
      const permissionLabelOf = (option) => {
        const fixed = PERMISSION_FIXED[option?.value]
        if (fixed === undefined) return option?.name ?? option?.value ?? ''
        const name = typeof option?.name === 'string' ? option.name : ''
        if (name === '' || name === option.value || name === 'Read Only' || name === 'Workspace Write' || name === 'Full access' || name === 'Auto review') return fixed.label
        return name
      }
      const permissionDescriptionOf = (option) => {
        const fixed = PERMISSION_FIXED[option?.value]
        const raw = typeof option?.description === 'string' ? option.description : ''
        if (fixed !== undefined && (raw === '' || /^[\x00-\x7F]*$/.test(raw))) return fixed.description
        return raw
      }
      const permissionDisplayName = (() => {
        if (currentPermission === '') return ''
        const fromCatalog = permissionOptions.find((o) => o.value === currentPermission)
        return permissionLabelOf(fromCatalog ?? { value: currentPermission, name: '' })
      })()
      const permissionRisk = (value) => value === 'danger-full-access' || value === 'auto'
      const permissionFromCatalog = (value) => permissionOptions.find((o) => o.value === value) ?? null

      const composerCard = h(RemoteComposer, {
        session, target, running, queue, sending, draft, setDraft, send,
        modelDisplayName, modelDirectory, currentModelId, currentProviderId, currentEffortId, currentEffortName, efforts,
        permissionOptions, currentPermission, permissionDisplayName, permissionRisk, permissionFromCatalog,
        onError: (message) => setError(message),
        reload: () => void load(false),
      })

      return h('div', {
        'data-dsb-remote-overlay': 'true',
        style: {
          position: 'fixed',
          left: rect.left,
          top: rect.top,
          width: rect.width,
          height: rect.height,
          zIndex: 60,
          display: 'flex', flexDirection: 'column',
          background: 'var(--dsw-alias-bg-base,#fff)',
          color: 'var(--dsw-alias-label-primary,#1f2328)',
          fontFamily: 'inherit',
          boxSizing: 'border-box',
          overflow: 'hidden',
        },
        onClick: (e) => e.stopPropagation(),
      },
        // Native page mode: the native page brings its own session title and
        // tab row, so our overlay header (title + 对话/原生页面 tabs) would be
        // a second duplicate header. Show only a slim utility strip instead.
        nativeView
          ? h('div', {
            'data-dsb-native-chrome': '',
            style: {
              flex: 'none', display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 4,
              padding: '2px 8px', boxSizing: 'border-box',
              borderBottom: '0.5px solid var(--dsw-alias-border-l3)',
              background: 'var(--dsw-alias-bg-base, #fff)', minHeight: 26,
            },
          },
            h('span', { style: { marginRight: 'auto', paddingLeft: 8, fontSize: 11.5, color: 'var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary))' } }, `远端 · ${target.peerName} 的原生页面`),
            h('button', {
              type: 'button', title: '切换到仿写对话视图', onClick: () => setNativeView(false),
              style: { height: 22, padding: '0 8px', border: 'none', borderRadius: 6, background: 'transparent', color: 'var(--dsw-alias-label-secondary)', fontSize: 11.5, cursor: 'pointer' },
            }, '仿写对话'),
            h('button', {
              type: 'button', title: '退出远端会话', onClick: () => bridgeUi.closeRemoteSession(),
              style: { height: 22, padding: '0 8px', border: 'none', borderRadius: 6, background: 'transparent', color: 'var(--dsw-alias-label-secondary)', fontSize: 11.5, cursor: 'pointer' },
            }, '退出'),
          )
          : null,

        // Native session header: title row + 「对话」 tab.
        nativeView ? null : h('header', {
          style: {
            flex: 'none', display: 'flex', flexDirection: 'column', boxSizing: 'border-box',
            padding: '10px 28px 0 20px', borderBottom: '0.5px solid var(--dsw-alias-border-l3)', minHeight: 76,
          },
        },
          h('div', { style: { display: 'flex', alignItems: 'center', minHeight: 30, minWidth: 0 } },
            h('div', { style: { display: 'flex', flex: 1, alignItems: 'center', gap: 10, minWidth: 0 } },
              h('div', {
                title,
                style: { maxWidth: 520, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 14, lineHeight: '20px', fontWeight: 500, color: 'var(--dsw-alias-label-primary)' },
              }, title),
              h('span', {
                style: {
                  flex: 'none', fontSize: 12, lineHeight: '20px', color: 'var(--dsw-alias-label-tertiary)',
                  display: 'inline-flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap',
                },
              }, `远端 · ${target.peerName}`),
              running ? h('span', { style: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary)', flex: 'none' } }, '运行中') : null,
            ),
            h('div', { style: { display: 'flex', flex: 'none', alignItems: 'center', gap: 8, marginLeft: 20 } },
              h('button', {
                type: 'button', title: t('refresh'), 'aria-label': t('refresh'), onClick: () => void load(true),
                style: { display: 'grid', placeItems: 'center', width: 28, height: 28, border: 'none', background: 'transparent', borderRadius: 6, cursor: 'pointer', color: 'var(--dsw-alias-label-secondary)' },
              }, uiPrimitives?.IconRefreshOutlineRegular !== undefined ? h(uiPrimitives.IconRefreshOutlineRegular, { size: 15 }) : '↻'),
              h('button', {
                type: 'button', title: showPanel ? '隐藏状态' : '显示状态', 'aria-label': showPanel ? '隐藏状态' : '显示状态',
                onClick: () => setShowPanel((v) => !v),
                style: { display: 'grid', placeItems: 'center', width: 28, height: 28, border: 'none', background: 'transparent', borderRadius: 6, cursor: 'pointer', color: 'var(--dsw-alias-label-secondary)' },
              }, uiPrimitives?.IconFlatListOutlineRegular !== undefined ? h(uiPrimitives.IconFlatListOutlineRegular, { size: 15 }) : '▤'),
              h('button', {
                type: 'button', onClick: () => bridgeUi.closeRemoteSession(), title: '返回本机会话', 'aria-label': '关闭远端会话',
                style: {
                  display: 'grid', placeItems: 'center', width: 28, height: 28, border: 'none', background: 'transparent', borderRadius: 6,
                  cursor: 'pointer', color: 'var(--dsw-alias-label-secondary)',
                },
              }, uiPrimitives?.IconCloseOutlineRegular !== undefined ? h(uiPrimitives.IconCloseOutlineRegular, { size: 15 }) : '✕'),
            ),
          ),
          h('div', { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: '16px 20px', width: '100%', minWidth: 0, marginTop: 10, paddingLeft: 8 } },
            h('div', { role: 'tablist', style: { display: 'flex', flexWrap: 'wrap', gap: 32, minWidth: 0, minHeight: 25 } },
              h('button', {
                type: 'button', role: 'tab', 'aria-selected': !nativeView,
                onClick: () => setNativeView(false),
                style: {
                  position: 'relative', boxSizing: 'border-box', minHeight: 35, margin: '-10px -10px 0', padding: '10px 10px 9px',
                  border: 'none', background: 'transparent', fontSize: 13, lineHeight: '16px', fontWeight: 500,
                  color: nativeView ? 'var(--dsw-alias-label-secondary)' : 'var(--dsw-alias-state-business-primary)', cursor: 'pointer',
                },
              }, '对话',
              !nativeView ? h('span', { style: { position: 'absolute', right: 10, bottom: -1, left: 10, height: 2, borderRadius: 2, background: 'var(--dsw-alias-state-business-primary)' } }) : null),
              h('button', {
                type: 'button', role: 'tab', 'aria-selected': nativeView, 'data-dsb-native-tab': '',
                onClick: () => void openNative(),
                style: {
                  position: 'relative', boxSizing: 'border-box', minHeight: 35, margin: '-10px -10px 0', padding: '10px 10px 9px',
                  border: 'none', background: 'transparent', fontSize: 13, lineHeight: '16px', fontWeight: 500,
                  color: nativeView ? 'var(--dsw-alias-state-business-primary)' : 'var(--dsw-alias-label-secondary)', cursor: 'pointer',
                },
              }, '原生页面',
              nativeView ? h('span', { style: { position: 'absolute', right: 10, bottom: -1, left: 10, height: 2, borderRadius: 2, background: 'var(--dsw-alias-state-business-primary)' } }) : null),
            ),
          ),
        ),

        // Native page tab: the peer's own DSH Web app in an iframe.
        nativeView
          ? h('div', {
            'data-dsb-native-page': 'true',
            style: { flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column', position: 'relative', background: '#fff' },
          },
            nativeError !== ''
              ? h('div', { style: { padding: '48px 24px', textAlign: 'center', fontSize: 13, color: T.err } },
                  `无法打开原生页面：${nativeError}`,
                  h('div', { style: { marginTop: 12 } },
                    h('button', {
                      type: 'button',
                      onClick: () => { setNativeError(''); setNativeUrl(''); void openNative() },
                      style: { height: 30, padding: '0 14px', borderRadius: 8, border: '0.5px solid var(--dsw-alias-border-l3)', background: 'transparent', color: 'var(--dsw-alias-label-primary)', fontSize: 12.5, cursor: 'pointer' },
                    }, '重试')))
              : nativeUrl !== ''
                ? h('iframe', {
                  src: nativeUrl,
                  title: `${title} — 原生页面`,
                  'data-dsb-native-frame': '',
                  style: { flex: '1 1 auto', width: '100%', minHeight: 0, border: 0, display: 'block', background: '#fff' },
                  allow: 'clipboard-read; clipboard-write',
                })
                : h('div', { style: { padding: '60px 24px', textAlign: 'center', fontSize: 13, color: 'var(--dsw-alias-label-secondary,#888)' } },
                    nativeBusy ? '正在打开远端原生页面…' : '正在准备远端原生页面…'),
          )
          : null,

        // Conversation + floating right-hand session card.
        h('div', { style: { flex: '1 1 auto', minHeight: 0, position: 'relative', display: nativeView ? 'none' : 'flex', overflow: 'hidden' } },
          h('div', {
            ref: scrollRef,
            onScroll: (e) => {
              const el = e.currentTarget
              stickBottomRef.current = (el.scrollHeight - el.scrollTop - el.clientHeight) < 140
            },
            style: { flex: '1 1 auto', minWidth: 0, overflowY: 'auto', overflowX: 'clip', padding: `16px ${showPanel ? '356px' : '16px'} 24px 24px` },
          },
            h('div', {
              style: {
                maxWidth: 'var(--dsh-chat-content-width, 760px)', margin: '0 auto',
                display: 'flex', flexDirection: 'column',
              },
            },
              loading && rawItems.length === 0
                ? h('div', { style: { textAlign: 'center', padding: '60px 0', fontSize: 13, color: 'var(--dsw-alias-label-secondary,#888)' } }, '正在连接远端会话…')
                : null,
              !loading && rawItems.length === 0 && error === ''
                ? h('div', { style: { textAlign: 'center', padding: '60px 0', fontSize: 13, color: 'var(--dsw-alias-label-secondary,#888)' } }, t('sessionEmpty'))
                : null,
              ...turnElements,
              error !== ''
                ? h('div', { style: { fontSize: 12, color: T.err, marginTop: 8 } }, `连接远端会话失败：${error}`)
                : null,
            ),
          ),
          showPanel
            ? h(RemoteSessionPanel, { session, target, running })
            : null,
        ),

        nativeView ? null : composerCard,
      )
    }

    /** Native 「深度求索中，用时 …」 blue shimmer line with a live one-second clock. */
    function RemoteRunningStatus({ startedAt }) {
      const [now, setNow] = useState(() => Date.now())
      useEffect(() => {
        const id = setInterval(() => setNow(Date.now()), 1000)
        return () => clearInterval(id)
      }, [])
      const secs = Math.max(1, Math.floor((now - (Number(startedAt) || now)) / 1000))
      const m = Math.floor(secs / 60)
      const s = secs % 60
      const duration = m > 0 ? `${m}分${s}秒` : `${s}秒`
      return h('div', {
        style: {
          display: 'inline-flex', alignItems: 'center', gap: 6, marginTop: 4,
          fontSize: 'calc(var(--dsh-content-font-size, 14px) - 2px)', lineHeight: 22,
          color: 'var(--dsw-alias-label-deep-diving)',
          ['--dsw-alias-label-shimmer']: 'var(--dsw-alias-label-deep-diving-shimmer)',
        },
      }, h('span', { style: { fontVariantNumeric: 'tabular-nums' } },
        h(RemoteShimmer, { text: `深度求索中，用时 ${duration} ···` })))
    }

    function DevicesPage({ onClose }) {
      const [status, setStatus] = useState(null)
      const [statusError, setStatusError] = useState('')
      const [tab, setTab] = useState(() => (bridgeUi.selection === null ? 'devices' : 'session'))
      const [groups, setGroups] = useState([])
      const [groupsLoading, setGroupsLoading] = useState(false)
      const [groupsError, setGroupsError] = useState('')
      const [selected, setSelected] = useState(() => (bridgeUi.selection === null ? null : {
        peer: bridgeUi.selection.peer,
        workspaceId: bridgeUi.selection.workspaceId ?? null,
        id: bridgeUi.selection.id ?? null,
      }))
      const [session, setSession] = useState(null)
      const [sessionLoading, setSessionLoading] = useState(false)
      const [sessionError, setSessionError] = useState('')
      const [draft, setDraft] = useState('')
      const [sending, setSending] = useState(false)
      const [pairOpen, setPairOpen] = useState(false)
      const [dialog, setDialog] = useState(null)
      const [notice, setNotice] = useState(null)
      const noticeTimerRef = useRef(null)
      const pushNotice = useCallback((next) => {
        if (noticeTimerRef.current !== null) clearTimeout(noticeTimerRef.current)
        noticeTimerRef.current = null
        if (next === null || next === undefined) { setNotice(null); return }
        setNotice({ ...next, id: Date.now() })
        noticeTimerRef.current = setTimeout(() => setNotice(null), 4200)
      }, [])
      useEffect(() => () => { if (noticeTimerRef.current !== null) clearTimeout(noticeTimerRef.current) }, [])
      const locale = useLocale()
      const t = useMemo(() => createTranslator(locale), [locale])

      const refreshStatus = useCallback(async () => {
        try {
          const data = await api('status')
          setStatus(data)
          setStatusError('')
        } catch (error) {
          setStatusError(String(error?.message ?? error))
        }
      }, [])

      useEffect(() => {
        void refreshStatus()
        const timer = setInterval(() => void refreshStatus(), 5000)
        return () => clearInterval(timer)
      }, [refreshStatus])

      useEffect(() => {
        const apply = () => {
          if (bridgeUi.pendingSelection !== null) {
            setTab('session')
            setSelected({ peer: bridgeUi.pendingSelection.peer, workspaceId: bridgeUi.pendingSelection.workspaceId ?? null, id: bridgeUi.pendingSelection.id ?? null })
            setSession(null)
            bridgeUi.pendingSelection = null
          }
          if (bridgeUi.pendingPair) {
            bridgeUi.pendingPair = false
            setPairOpen(true)
          }
        }
        apply()
        return bridgeUi.subscribe((event) => {
          if (event.type === 'selection' && event.selection !== null) {
            setTab('session')
            setSelected({ peer: event.selection.peer, workspaceId: event.selection.workspaceId ?? null, id: event.selection.id ?? null })
            setSession(null)
          }
          if (event.type === 'pair') setPairOpen(true)
        })
      }, [])

      const loadWorkspaces = useCallback(async (snapshot) => {
        if (snapshot === null) return
        setGroupsLoading(true)
        setGroupsError('')
        try {
          const local = await api('workspaces?peer=local')
          const next = [{
            peer: 'local',
            device: local.device,
            workspaces: local.workspaces ?? [],
            loose: local.loose ?? [],
            error: '',
          }]
          setGroups([...next])
          for (const peer of snapshot.peers ?? []) {
            if (!peer.online) {
              next.push({ peer: peer.id, device: peer, workspaces: [], loose: [], error: t('offline') })
              setGroups([...next])
              continue
            }
            try {
              const remote = await api(`workspaces?peer=${encodeURIComponent(peer.id)}`)
              next.push({
                peer: peer.id,
                device: peer,
                workspaces: remote.workspaces ?? [],
                loose: remote.loose ?? [],
                error: '',
              })
            } catch (error) {
              next.push({ peer: peer.id, device: peer, workspaces: [], loose: [], error: String(error?.message ?? error) })
            }
            setGroups([...next])
          }
        } catch (error) {
          setGroupsError(String(error?.message ?? error))
        } finally {
          setGroupsLoading(false)
        }
      }, [t])

      useEffect(() => {
        if (status !== null) void loadWorkspaces(status)
      }, [status?.device?.id, status?.peers?.length, loadWorkspaces])

      // Refresh workspace lists when a device goes online.
      useEffect(() => {
        if (status === null) return
        const onlineKey = status.peers.map((peer) => `${peer.id}:${peer.online}`).join(',')
        const timer = setTimeout(() => void loadWorkspaces(status), 400)
        return () => clearTimeout(timer)
      }, [status?.peers?.map?.((peer) => `${peer.id}:${peer.online}`)?.join(','), loadWorkspaces])

      useEffect(() => {
        if (selected === null) {
          setSession(null)
          return
        }
        let cancelled = false
        const load = async () => {
          setSessionLoading(true)
          setSessionError('')
          try {
            const data = await api(`session?peer=${encodeURIComponent(selected.peer)}&id=${encodeURIComponent(selected.id)}`)
            if (!cancelled) setSession(data)
          } catch (error) {
            if (!cancelled) setSessionError(String(error?.message ?? error))
          } finally {
            if (!cancelled) setSessionLoading(false)
          }
        }
        void load()
        const timer = setInterval(() => void load(), 4500)
        return () => {
          cancelled = true
          clearInterval(timer)
        }
      }, [selected?.peer, selected?.id])

      const allFlat = useMemo(() => {
        const workspaces = []
        for (const group of groups) {
          for (const workspace of group.workspaces ?? []) {
            workspaces.push({ ...workspace, peer: group.peer, peerName: group.device?.name ?? t('local') })
          }
        }
        return workspaces
      }, [groups, t])

      const selectedWorkspace = useMemo(() => {
        if (selected === null) return null
        return allFlat.find((workspace) => workspace.peer === selected.peer && workspace.id === selected.workspaceId) ?? null
      }, [allFlat, selected])

      const sendPrompt = async () => {
        if (selected === null || draft.trim() === '' || sending) return
        setSending(true)
        try {
          await api('session/prompt', {
            peer: selected.peer,
            sessionId: selected.id,
            text: draft.trim(),
            mode: 'queue',
          })
          setDraft('')
          setTimeout(async () => {
            try {
              const data = await api(`session?peer=${encodeURIComponent(selected.peer)}&id=${encodeURIComponent(selected.id)}`)
              setSession(data)
            } catch {
              /* polling will retry */
            }
          }, 900)
        } catch (error) {
          setSessionError(String(error?.message ?? error))
        } finally {
          setSending(false)
        }
      }

      const renderWorkspaceTree = () => {
        if (groupsLoading && groups.length === 0) return h('div', { style: S.small }, t('loadingWorkspaces'))
        if (groupsError !== '') return h('div', { style: S.error }, groupsError)
        const blocks = groups.map((group) => {
          const deviceName = group.peer === 'local' ? t('local') : group.device?.name ?? t('unknown')
          const workspaces = group.workspaces ?? []
          if (workspaces.length === 0 && (group.error === '' || group.peer === 'local')) {
            return h('div', { key: group.peer, style: S.deviceBlock },
              h('div', { style: S.deviceHead },
                h('span', { style: { ...S.dot, background: group.peer === 'local' ? T.brand : T.idle } }),
                h('span', { style: S.deviceName }, deviceName),
                h('span', { style: { ...S.small, marginLeft: 'auto' } }, '0'),
              ),
              h('div', { style: { padding: '9px 10px', ...S.small } }, t('emptyWorkspaces')),
            )
          }
          return h('div', { key: group.peer, style: S.deviceBlock },
            h('div', { style: S.deviceHead },
              h('span', { style: { ...S.dot, background: group.error === '' ? T.ok : T.err } }),
              h('span', { style: S.deviceName }, deviceName),
              h('span', { style: { ...S.small, marginLeft: 'auto' } }, workspaces.length),
            ),
            group.error === '' ? null : h('div', { style: { padding: '8px 10px', ...S.error } }, group.error),
            workspaces.map((workspace) => h('div', {
              key: workspace.id,
              role: 'button',
              tabIndex: 0,
              onClick: () => {
                setSelected({ peer: group.peer, workspaceId: workspace.id, id: null })
                setSession(null)
              },
              onKeyDown: (event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  setSelected({ peer: group.peer, workspaceId: workspace.id, id: null })
                }
              },
              style: {
                ...S.workspaceRow,
                ...(selected !== null && selected.peer === group.peer && selected.workspaceId === workspace.id ? S.workspaceRowOn : {}),
              },
            },
            h('span', { style: { fontSize: 13, opacity: 0.7 } }, '▸'),
            h('span', { style: S.workspaceTitle, title: workspace.path }, workspace.title),
            h('span', { style: { ...S.small, marginLeft: 'auto' } }, workspace.sessions?.length ?? 0),
            )),
            group.loose?.length > 0 ? h('div', { style: { padding: '8px 10px', borderTop: `1px solid ${T.border}` } },
              h('div', { style: { ...S.small, marginBottom: 4 } }, t('sessionPicker')),
              group.loose.slice(0, 8).map((item) => h('div', {
                key: item.id,
                role: 'button',
                tabIndex: 0,
                style: { ...S.sessionRow, padding: '4px 0', borderTop: 'none' },
                onClick: () => setSelected({ peer: group.peer, workspaceId: null, id: item.id }),
              }, h('span', { style: S.sessionTitle }, item.title))),
            ) : null,
          )
        })
        return h('div', { style: S.list }, blocks)
      }

      const renderWorkspaceDetail = () => {
        if (selected === null) {
          return h(Empty, { title: t('selectWorkspace'), hint: t('selectWorkspaceHint') })
        }
        if (selected.id !== null) return renderSession()
        const workspace = selectedWorkspace
        if (workspace === null) return h(Empty, { title: t('selectWorkspace') })
        return h('div', { style: S.detail },
          h('div', { style: S.detailHead },
            h('div', { style: { minWidth: 0 } },
              h('h2', { style: S.sectionTitle }, workspace.title),
              h('div', { style: S.path }, workspace.path ?? ''),
              h('div', { style: { ...S.small, marginTop: 4 } }, `${workspace.peerName} · ${t('sessionCount', { n: workspace.sessions?.length ?? 0 })}`),
            ),
            h('div', { style: S.row },
              h(Btn, {
                onClick: async () => {
                  setNotice(null)
                  try {
                    const result = await api('files/pull', { peer: workspace.peer, workspaceId: workspace.id })
                    setNotice({ kind: 'ok', text: t('pullDone', { files: result.files, bytes: fmtBytes(result.bytes), path: result.destination }) })
                  } catch (error) {
                    setNotice({ kind: 'err', text: String(error?.message ?? error) })
                  }
                },
              }, t('pullWorkspace')),
              workspace.peer === 'local'
                ? h(Btn, { variant: 'primary', onClick: () => openWorkspaceInDsh(workspace.id) }, t('openLocal'))
                : h(Btn, {
                    variant: 'primary',
                    onClick: () => setDialog({
                      kind: 'prompt',
                      title: t('newSessionPromptTitle'),
                      fieldLabel: t('fieldPrompt'),
                      multiline: true,
                      allowEmpty: true,
                      confirmLabel: t('newSession'),
                      value: '',
                      onSubmit: async (_req, text) => {
                        const created = await api('session/create', { peer: workspace.peer, workspaceId: workspace.id, text })
                        setSelected({ peer: workspace.peer, workspaceId: workspace.id, id: created.sessionId })
                      },
                    }),
                  }, t('newSession')),
            ),
          ),
          notice === null ? null : h('div', { style: notice.kind === 'ok' ? S.okBox : S.error }, notice.text),
          (workspace.sessions ?? []).length === 0
            ? h(Empty, { title: t('emptySessions'), hint: t('emptySessionsHint') })
            : h('div', { style: S.cardTight },
                h('div', { style: { ...S.small, marginBottom: 4 } }, t('sessionCount', { n: workspace.sessions.length })),
                workspace.sessions.map((item) => h('div', {
                  key: item.id,
                  role: 'button',
                  tabIndex: 0,
                  onClick: () => setSelected({ peer: workspace.peer, workspaceId: workspace.id, id: item.id }),
                  onKeyDown: (event) => {
                    if (event.key === 'Enter') setSelected({ peer: workspace.peer, workspaceId: workspace.id, id: item.id })
                  },
                  style: S.sessionRow,
                },
                h('span', { style: { ...S.dot, background: item.live ? T.ok : T.idle } }),
                h('span', { style: S.sessionTitle, title: item.id }, item.title),
                h('span', { style: S.small }, fmtTime(item.updatedAt, t)),
                )),
              )
        )
      }

      const renderSession = () => {
        const peerName = selected.peer === 'local' ? t('local') : (status?.peers ?? []).find((peer) => peer.id === selected.peer)?.name ?? t('unknown')
        return h('div', { style: S.detail },
          h('div', { style: S.detailHead },
            h('div', { style: { minWidth: 0 } },
              h('div', { style: S.row },
                h(Btn, { style: S.btnSmall, onClick: () => { setSelected(null); setSession(null); setTab('devices') } }, '← ' + t('back')),
                h('span', { style: S.pill }, peerName),
                session?.state?.running === true ? h(StatusPill, { ok: true, text: t('sessionRunning') }) : null,
              ),
              h('h2', { style: { ...S.sectionTitle, marginTop: 8 } }, session?.title ?? t('loading')),
              h('div', { style: S.path }, session?.cwd ?? ''),
            ),
            selected.peer === 'local' ? h(Btn, { onClick: () => openSessionInDsh(selected.id) }, t('openLocal')) : null,
          ),
          sessionError === '' ? null : h('div', { style: S.error }, sessionError),
          sessionLoading && session === null
            ? h('div', { style: S.small }, t('loading'))
            : h('div', { style: S.messages },
                (session?.messages ?? []).length === 0
                  ? h('div', { style: S.small }, t('sessionEmpty'))
                  : session.messages.map((message) => h('div', {
                      key: message.id,
                      style: {
                        ...S.bubble,
                        ...(message.role === 'user' ? S.bubbleUser : S.bubbleAssistant),
                      },
                    },
                    h('div', { style: S.bubbleRole }, message.role === 'user' ? '你' : 'DSH'),
                    message.text,
                    )),
              ),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
            h('textarea', {
              style: S.textarea,
              value: draft,
              placeholder: t('messagePlaceholder'),
              onChange: (event) => setDraft(event.target.value),
              onKeyDown: (event) => {
                if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
                  event.preventDefault()
                  void sendPrompt()
                }
              },
            }),
            h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 } },
              h('span', { style: S.small }, '⌘/Ctrl + Enter'),
              h(Btn, { variant: 'primary', onClick: () => void sendPrompt(), disabled: sending || draft.trim() === '' }, sending ? t('sending') : t('send')),
            ),
          ),
        )
      }

      const renderWorkspacesTab = () => h('div', { style: S.layout },
        h('div', { style: S.cardTight },
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 } },
            h('span', { style: { ...S.small, fontWeight: 600 } }, t('allDevices')),
            h(Btn, { style: S.btnSmall, onClick: () => status !== null && void loadWorkspaces(status) }, t('refresh')),
          ),
          renderWorkspaceTree(),
        ),
        h('div', { style: S.card }, renderWorkspaceDetail()),
      )

      const renderDevicesTab = () => h('div', { style: { display: 'flex', flexDirection: 'column', gap: 14 } },
        h('div', { style: S.card },
          h('div', { style: S.row },
            h('div', { style: { flex: 1, minWidth: 0 } },
              h('h2', { style: S.sectionTitle }, t('local') + ' · ' + (status?.device?.name ?? '…')),
              h('div', { style: S.mono }, status?.device?.id ?? ''),
              h('div', { style: { ...S.small, marginTop: 4 } }, `${t('fingerprint')}: ${status?.device?.fingerprint ?? '—'}`),
              h('div', { style: { ...S.small } }, `${t('port')}: ${status?.device?.port ?? '—'} · ${(status?.device?.addresses ?? []).join('  ')}`),
            ),
            h(Btn, {
              onClick: () => setDialog({
                kind: 'prompt',
                title: t('renameDeviceTitle'),
                fieldLabel: t('deviceName'),
                value: status?.device?.name ?? '',
                confirmLabel: t('save'),
                onSubmit: async (_req, name) => {
                  await api('device/rename', { name })
                  await refreshStatus()
                },
              }),
            }, t('rename')),
          ),
        ),
        h('div', { style: S.card },
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' } },
            h('div', null,
              h('h2', { style: S.sectionTitle }, t('pairing')),
              h('p', { style: S.hint }, t('pairingHint')),
            ),
            h(Btn, { variant: 'primary', onClick: () => setPairOpen(true) }, t('addDevice')),
          ),
          (status?.peers ?? []).length === 0
            ? h('div', { style: { marginTop: 12 } }, h(Empty, { title: t('noPeers'), hint: t('noPeersHint') }))
            : h('table', { style: { ...S.table, marginTop: 12 } },
                h('thead', null, h('tr', null,
                  h('th', { style: S.th }, t('deviceName')),
                  h('th', { style: S.th }, '状态'),
                  h('th', { style: S.th }, t('fingerprint')),
                  h('th', { style: S.th }, t('lastSeen')),
                  h('th', { style: S.th }, ''),
                )),
                h('tbody', null, status.peers.map((peer) => h('tr', { key: peer.id },
                  h('td', { style: S.td },
                    h('div', { style: { fontWeight: 600 } }, peer.name),
                    h('div', { style: S.mono }, peer.id),
                  ),
                  h('td', { style: S.td },
                    h('div', { style: { display: 'inline-flex', alignItems: 'center', gap: 6 } },
                      h(ConnectionBadge, { mode: peer.activeTransport, latencyMs: peer.latencyMs, online: peer.online, t }),
                    ),
                  ),
                  h('td', { style: { ...S.td, ...S.mono } }, peer.fingerprint),
                  h('td', { style: S.td }, fmtTime(peer.lastSeenAt, t)),
                  h('td', { style: { ...S.td, textAlign: 'right' } },
                    h('div', { style: { display: 'inline-flex', gap: 6 } },
                      h(Btn, {
                        style: S.btnSmall,
                        title: 'WebRTC P2P',
                        onClick: async () => {
                          setNotice(null)
                          try {
                            const result = await api('peer/p2p', { peerId: peer.id })
                            await refreshStatus()
                            setNotice({ kind: result.connected ? 'ok' : 'err', text: `P2P: ${result.state}` })
                          } catch (error) {
                            setNotice({ kind: 'err', text: String(error?.message ?? error) })
                          }
                        },
                      }, peer.p2p === 'p2p' ? 'P2P ✓' : 'P2P'),
                      h(Btn, {
                        style: S.btnSmall,
                        onClick: async () => {
                          setNotice(null)
                          try {
                            await api('peer/ping', { peerId: peer.id })
                            await refreshStatus()
                            setNotice({ kind: 'ok', text: `${peer.name}: OK` })
                          } catch (error) {
                            setNotice({ kind: 'err', text: String(error?.message ?? error) })
                          }
                        },
                      }, t('ping')),
                      h(Btn, {
                        variant: 'danger',
                        style: S.btnSmall,
                        onClick: () => setDialog({
                          kind: 'confirm',
                          title: t('removeDeviceTitle'),
                          description: t('removeDeviceDesc', { name: peer.name }),
                          danger: true,
                          confirmLabel: t('removeConfirmAction'),
                          run: async () => {
                            await api('peer/remove', { peerId: peer.id })
                            await refreshStatus()
                          },
                        }),
                      }, t('remove')),
                    ),
                  ),
                ))),
              ),
          notice === null ? null : h('div', { style: { ...(notice.kind === 'ok' ? S.okBox : S.error), marginTop: 12 } }, notice.text),
        ),
        h(ProviderCard, { t, onNotice: pushNotice, status, onRefreshStatus: refreshStatus }),
        h('div', { style: S.card },
          h('h2', { style: S.sectionTitle }, t('security')),
          h('p', { style: { ...S.hint, marginTop: 8 } }, t('securityBody')),
        ),
      )

      const renderSyncTab = () => h(SyncTab, {
        status,
        groups,
        t,
        onNotice: pushNotice,
        onRefreshStatus: refreshStatus,
        notice: null,
      })

      const tabs = [
        ...(tab === 'session' && selected !== null ? [{ id: 'session', label: t('sessionTab') }] : []),
        { id: 'devices', label: t('tabDevices') },
        { id: 'sync', label: t('tabSync') },
      ]

      if (status === null) {
        return h('div', { style: S.root }, h('div', { style: S.inner },
          h('h1', { style: S.h1 }, t('title')),
          statusError === '' ? h('p', { style: S.hint }, t('loading')) : h('div', { style: S.error },
            t('statusError') + ': ' + statusError,
            h('div', { style: { marginTop: 8 } }, h(Btn, { onClick: () => void refreshStatus() }, t('retry'))),
          ),
        ))
      }

      return h('div', { style: S.root }, h('div', { style: S.inner },
        h('div', { style: S.header },
          h('div', null,
            h('h1', { style: S.h1 }, t('title')),
            h('p', { style: S.subtitle }, t('subtitle')),
          ),
          h('div', { style: S.row },
            h(StatusPill, {
              ok: status.relay.online,
              text: status.settings.relayUrl === '' ? t('relayUnset') : status.relay.online ? t('relayOnline') : t('relayOffline'),
              warn: status.settings.relayUrl !== '' && !status.relay.online,
            }),
            h(StatusPill, { ok: (status.peers ?? []).some((peer) => peer.online), text: `${(status.peers ?? []).filter((peer) => peer.online).length}/${(status.peers ?? []).length} ${t('online')}` }),
            h(StatusPill, { ok: (status.p2p?.active ?? 0) > 0, text: `P2P ${status.p2p?.active ?? 0}` }),
            h(Btn, { variant: 'primary', onClick: () => setPairOpen(true) }, '+ ' + t('addDevice')),
            onClose === undefined ? null : h(Btn, { onClick: onClose, title: t('cancel') }, '✕'),
          ),
        ),
        h('div', { style: S.tabs, role: 'tablist' }, tabs.map((item) => h('button', {
          key: item.id,
          type: 'button',
          role: 'tab',
          className: 'dsb-tab',
          'data-on': tab === item.id ? 'true' : undefined,
          'aria-selected': tab === item.id ? 'true' : 'false',
          onClick: () => { pushNotice(null); setTab(item.id) },
        }, item.label))),
        tab === 'session' && selected !== null ? renderSession() : tab === 'sync' ? renderSyncTab() : renderDevicesTab(),
        notice !== null
          ? h('div', { className: 'dsb-toast', 'data-kind': notice.kind, role: 'status' },
              h('span', { style: { flex: 1 } }, notice.text),
              h('button', { type: 'button', className: 'dsb-toast-close', 'aria-label': t('cancel'), onClick: () => pushNotice(null) }, '×'),
            )
          : null,
        pairOpen ? h(PairModal, {
          status,
          t,
          onClose: () => setPairOpen(false),
          onDone: async (message) => {
            setPairOpen(false)
            setNotice({ kind: 'ok', text: message })
            await refreshStatus()
            if (status !== null) await loadWorkspaces(status)
          },
        }) : null,
        dialog?.kind === 'prompt'
          ? h(PromptDialog, {
              key: dialog.title,
              request: dialog,
              t,
              onClose: () => setDialog(null),
              onSubmit: (req, value) => req.onSubmit(req, value),
            })
          : dialog?.kind === 'confirm'
            ? h(ConfirmDialog, { request: dialog, t, onClose: () => setDialog(null) })
            : null,
      ))
    }

    function PairModal({ status, t, onClose, onDone }) {
      const [mode, setMode] = useState('owner')
      const [invite, setInvite] = useState(null)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')
      const [copied, setCopied] = useState(false)
      const [code, setCode] = useState('')
      const [relayUrl, setRelayUrl] = useState(status?.settings?.relayUrl ?? '')
      const [inviteText, setInviteText] = useState('')
      const [remaining, setRemaining] = useState(0)
      const [tsScanning, setTsScanning] = useState(false)
      const [tsDevices, setTsDevices] = useState(null)
      const [pairingPeerIp, setPairingPeerIp] = useState('')
      const [manualTsIp, setManualTsIp] = useState('')

      const scanTailscale = async (silent = false, extraIps = null) => {
        setTsScanning(true)
        if (!silent) setError('')
        try {
          const extras = extraIps ?? (manualTsIp.trim() !== '' ? [manualTsIp.trim()] : [])
          const data = await api('pair/tailscale-discover', { code, extraAddresses: extras })
          setTsDevices(data)
        } catch (error) {
          if (!silent) setError(String(error?.message ?? error))
        } finally {
          setTsScanning(false)
        }
      }

      // Auto-scan Tailscale once when the modal opens so remote users immediately see their other computer.
      useEffect(() => {
        void scanTailscale(true)
      }, [])

      const pairDirectToDevice = async (item, knownCode = '') => {
        const useCode = String(knownCode || code || '').trim()
        if (useCode === '') {
          setError(t('tsNeedCodeHint', { name: item.deviceName }))
          return
        }
        setPairingPeerIp(item.ip)
        setBusy(true)
        setError('')
        try {
          const result = await api('pair/join', { code: useCode, relayUrl: '' })
          await onDone(t('paired', { name: result.peer?.name ?? item.deviceName }))
        } catch (error) {
          setError(String(error?.message ?? error))
        } finally {
          setBusy(false)
          setPairingPeerIp('')
        }
      }

      useEffect(() => {
        if (invite === null) return
        const tick = () => setRemaining(Math.max(0, Math.ceil((invite.expiresAt - Date.now()) / 1000)))
        tick()
        const timer = setInterval(tick, 1000)
        return () => clearInterval(timer)
      }, [invite])

      const generate = async () => {
        setBusy(true)
        setError('')
        try {
          const data = await api('pair/invite', {})
          setInvite(data.invite)
        } catch (error) {
          setError(String(error?.message ?? error))
        } finally {
          setBusy(false)
        }
      }

      const join = async () => {
        const normalized = code.replace(/[^A-Za-z0-9]/g, '').toUpperCase()
        if (!/^[A-Z0-9]{8,20}$/.test(normalized)) {
          setError(t('codePlaceholder'))
          return
        }
        setBusy(true)
        setError('')
        try {
          let parsed = null
          if (inviteText.trim() !== '') {
            try {
              parsed = JSON.parse(inviteText)
            } catch {
              throw new Error('邀请 JSON 格式不正确')
            }
          }
          const result = await api('pair/join', {
            code: normalized,
            relayUrl: relayUrl.trim(),
            ...(parsed === null ? {} : { invite: parsed }),
          })
          await onDone(t('paired', { name: result.peer?.name ?? t('unknown') }))
        } catch (error) {
          setError(String(error?.message ?? error))
        } finally {
          setBusy(false)
        }
      }

      return h(Modal, {
        title: t('pairing'),
        subtitle: t('pairingHintTailscale'),
        onClose,
        wide: true,
      },
      h('div', { style: { ...S.row, marginBottom: 14 } },
        h(Btn, { variant: mode === 'owner' ? 'primary' : 'default', style: S.btnSmall, onClick: () => { setMode('owner'); setError('') } }, t('createCode')),
        h(Btn, { variant: mode === 'join' ? 'primary' : 'default', style: S.btnSmall, onClick: () => { setMode('join'); setError('') } }, t('joinTitle')),
      ),
      // Always-visible Tailscale online devices strip (works in both owner & join mode)
      tsDevices !== null && (tsDevices.devices?.length > 0 || tsDevices.unresponsiveNodes?.length > 0) ? h('div', { style: { marginBottom: 14, padding: '10px 12px', borderRadius: 10, background: T.layer1, border: `1px solid ${T.border}` } },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
          h('span', { style: { width: 7, height: 7, borderRadius: 99, background: '#16a34a' } }),
          h('strong', { style: { fontSize: 12 } }, t('tsDetectedDevices')),
          h('span', { style: { fontSize: 11, color: T.sub } }, `发现 ${tsDevices.devices.length} 台设备桥`),
          h('span', { style: { flex: 1 } }),
          h('button', { type: 'button', onClick: () => void scanTailscale(false), disabled: tsScanning, style: { background: 'none', border: 'none', color: T.brand, fontSize: 11.5, cursor: 'pointer' } }, tsScanning ? t('tsScanning') : t('refresh')),
        ),
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6, marginTop: 8 } },
          tsDevices.devices.map((d) => h('div', { key: d.deviceId || d.ip, style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', fontSize: 12 } },
            h('strong', null, d.deviceName),
            h('span', { style: { fontSize: 11, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', color: T.sub } }, d.ip),
            d.hasActiveInvite ? h('span', { style: { ...S.pill, color: T.ok, fontSize: 10.5 } }, t('tsPeerWaiting')) : h('span', { style: { fontSize: 11, color: T.sub } }, t('tsPeerIdle')),
            h('span', { style: { flex: 1 } }),
            mode === 'join'
              ? h(Btn, { style: S.btnSmall, variant: d.hasActiveInvite ? 'primary' : 'default', disabled: busy, onClick: () => void pairDirectToDevice(d) }, busy && pairingPeerIp === d.ip ? t('joining') : (d.hasActiveInvite ? t('tsPairNow') : t('tsPairByCode')))
              : null,
          )),
          // Online Tailscale nodes where the bridge port did not answer yet:
          (tsDevices.unresponsiveNodes ?? []).slice(0, 5).map((n) => h('div', {
            key: `unresponsive:${n.ip}`,
            style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 11.5, paddingTop: 6, borderTop: `1px dashed ${T.border}`, color: T.sub },
          },
            h('span', { style: { width: 7, height: 7, borderRadius: 99, background: '#d97706' } }),
            h('strong', { style: { color: T.text, fontWeight: 500 } }, n.hostname),
            h('span', { style: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' } }, n.ip),
            h('span', null, t('tsNodeNoBridgeHint')),
            h(Btn, {
              style: { ...S.btnSmall, height: 22, fontSize: 11 },
              onClick: () => {
                const cmd = 'netsh advfirewall firewall add rule name="DSH Device Bridge" dir=in action=allow protocol=TCP localport=51888-51911'
                navigator.clipboard.writeText(cmd).catch(() => {})
                setError('已复制防火墙放行命令！请在对方电脑用管理员身份打开 PowerShell 粘贴执行，然后回来点「刷新」。')
              },
            }, t('tsCopyFirewallCmd')),
          )),
          h('div', { style: { display: 'flex', gap: 6, marginTop: 8, alignItems: 'center' } },
            h('input', {
              style: { ...S.input, height: 28, fontSize: 12, flex: 1, maxWidth: 260 },
              value: manualTsIp,
              onChange: (e) => setManualTsIp(e.target.value),
              placeholder: t('tsManualIpPlaceholder'),
            }),
            h(Btn, { style: S.btnSmall, disabled: tsScanning || manualTsIp.trim() === '', onClick: () => void scanTailscale(false, [manualTsIp.trim()]) }, t('tsCheckThisIp')),
          ),
        ),
      ) : (tsDevices !== null ? h('div', { style: { marginBottom: 14, padding: '8px 12px', borderRadius: 8, background: T.layer1, border: `1px dashed ${T.border}`, fontSize: 11.5, color: T.sub, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
        h('span', null, t('tsNoNodesSeen')),
        h('span', { style: { flex: 1 } }),
        h('button', { type: 'button', onClick: () => void scanTailscale(false), disabled: tsScanning, style: { background: 'none', border: 'none', color: T.brand, fontSize: 11.5, cursor: 'pointer' } }, tsScanning ? t('tsScanning') : t('refresh')),
      ) : null),
      mode === 'owner'
        ? h('div', null,
            invite === null
              ? h('div', null,
                  h(Empty, { title: t('createCode'), hint: t('codeHint', { time: '10:00' }) }),
                  h('div', { style: { marginTop: 12 } }, h(Btn, { variant: 'primary', onClick: () => void generate(), disabled: busy }, busy ? t('generating') : t('generate'))),
                )
              : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
                  h('div', { style: S.code }, String(invite.code).match(/.{1,4}/g)?.join('-') ?? invite.code),
                  h('div', { style: { textAlign: 'center', ...S.small } }, t('codeHint', { time: `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')}` })),
                  h('div', { style: { ...S.small, padding: '8px 10px', borderRadius: 8, background: 'rgba(22,163,74,.08)', color: T.ok } }, t('tsOwnerReadyHint')),
                  invite.relayUrl !== '' ? h('div', { style: S.field },
                    h('label', { style: S.label }, t('relay')),
                    h('div', { style: { ...S.mono, padding: '8px 10px', border: `1px solid ${T.border}`, borderRadius: 6 } }, invite.relayUrl),
                  ) : null,
                  h('div', { style: S.row },
                    h(Btn, {
                      onClick: async () => {
                        try {
                          await navigator.clipboard.writeText(invite.inviteText)
                          setCopied(true)
                          setTimeout(() => setCopied(false), 1500)
                        } catch {
                          setError('浏览器不允许复制')
                        }
                      },
                    }, copied ? t('copied') : t('copyInvite')),
                    h('span', { style: S.small }, t('pairingWait')),
                  ),
                  h('details', null,
                    h('summary', { style: { ...S.small, cursor: 'pointer' } }, '邀请 JSON'),
                    h('textarea', { style: { ...S.textarea, marginTop: 8, minHeight: 90 }, readOnly: true, value: invite.inviteText }),
                  ),
                ),
          )
        : h('div', null,
            h('div', { style: S.field },
              h('label', { style: S.label }, t('codeLabel')),
              h('input', {
                style: { ...S.input, fontSize: 18, letterSpacing: 4, textAlign: 'center' },
                value: code,
                onChange: (event) => setCode(event.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 20)),
                placeholder: 'XXXX-XXXX-XXXX',
                inputMode: 'text',
                maxLength: 20,
              }),
            ),
            h('div', { style: { ...S.small, marginBottom: 10, color: T.sub } }, t('joinTsHint')),
            h('details', { style: { marginBottom: 12 } },
              h('summary', { style: { ...S.small, cursor: 'pointer', marginBottom: 6 } }, t('tsAdvancedPairOptions')),
              h('div', { style: S.field },
                h('label', { style: S.label }, `${t('relay')}（${t('optionalLabel')}）`),
                h('input', { style: S.input, value: relayUrl, onChange: (event) => setRelayUrl(event.target.value), placeholder: t('relayPlaceholder') }),
                h('span', { style: S.small }, t('joinHint')),
              ),
              h('div', { style: S.field },
                h('label', { style: S.label }, t('invitePlaceholder')),
                h('textarea', { style: { ...S.textarea, minHeight: 90 }, value: inviteText, onChange: (event) => setInviteText(event.target.value), placeholder: '{"v":1,...}' }),
              ),
            ),
            error === '' ? null : h('div', { style: { ...S.error, marginBottom: 10, whiteSpace: 'pre-wrap' } }, error),
            h('div', { style: S.row },
              h(Btn, { variant: 'primary', onClick: () => void join(), disabled: busy }, busy ? t('joining') : t('join')),
              h(Btn, { onClick: () => void scanTailscale(false), disabled: tsScanning }, tsScanning ? t('tsScanning') : t('tsScanButton')),
              h(Btn, { onClick: onClose }, t('cancel')),
            ),
          ),
      error !== '' && mode === 'owner' ? h('div', { style: { ...S.error, marginTop: 10 } }, error) : null,
      )
    }

    /**
     * Unified transport & service-provider card with a segmented selector.
     * Only ONE provider panel renders at a time — no stacked flat cards.
     * Selecting a segment also sets settings.providerKind on the Host so the
     * bridge immediately prefers that provider's transport URLs.
     */
    function ProviderCard({ t, onNotice, status, onRefreshStatus }) {
      const [provider, setProvider] = useState(() => status?.provider ? { ...status.provider, providerName: status.provider.providerName || t('provTabAuto') } : null)
      const [busy, setBusy] = useState('')
      const [token, setToken] = useState('')
      const [tsKey, setTsKey] = useState('')
      const [manualUrl, setManualUrl] = useState(() => status?.provider?.gateway?.manualUrl ?? '')
      const [relayUrl, setRelayUrl] = useState(() => status?.settings?.relayUrl ?? '')
      const [relayToken, setRelayToken] = useState('')
      const [confirmAsk, setConfirmAsk] = useState(null)
      const [showPlanCompare, setShowPlanCompare] = useState(false)
      const [showManual, setShowManual] = useState(false)
      const relayTokenInputRef = useRef(null)

      const load = useCallback(async () => {
        try {
          const data = await api('provider')
          if (data?.provider) setProvider(data.provider)
        } catch { /* keep last snapshot */ }
      }, [])

      useEffect(() => {
        void load()
        const timer = setInterval(() => void load(), 15_000)
        return () => clearInterval(timer)
      }, [load])

      useEffect(() => {
        setRelayUrl(status?.settings?.relayUrl ?? '')
      }, [status?.settings?.relayUrl])

      const act = async (name, path, body, msg) => {
        setBusy(name)
        try {
          const timeoutMs = ['connect', 'tsConnect', 'purge', 'loginBrowser', 'funnel'].includes(name) ? 160_000 : 45_000
          const data = await api(path, body ?? {}, timeoutMs)
          if (data?.provider) {
            setProvider(data.provider)
            if (data.provider.providerKind !== undefined && name === 'select') {
              const label = data.provider.providerName || tabs.find((tb) => tb.id === data.provider.providerKind)?.label || data.provider.providerKind
              onNotice({ kind: 'ok', text: t('providerSwitched', { name: label }) })
            }
          } else await load()
          if (msg) onNotice({ kind: 'ok', text: msg })
          return data
        } catch (error) {
          onNotice({ kind: 'err', text: String(error?.message ?? error) })
          return null
        } finally {
          setBusy('')
        }
      }

      const saveRelay = async () => {
        setBusy('saveRelay')
        try {
          const tok = relayTokenInputRef.current?.value ?? ''
          await api('settings', { relayUrl: relayUrl.trim(), ...(tok === '' ? {} : { relayToken: tok }) })
          if (onRefreshStatus) await onRefreshStatus()
          onNotice({ kind: 'ok', text: t('relaySaved') })
          if (relayTokenInputRef.current) relayTokenInputRef.current.value = ''
        } catch (error) {
          onNotice({ kind: 'err', text: String(error?.message ?? error) })
        } finally {
          setBusy('')
        }
      }

      const p = provider ?? {}
      const kind = p.kind ?? status?.settings?.providerKind ?? 'auto'
      const ts = p.providers?.tailscale ?? {}
      const gw = p.gateway ?? {}
      const p2p = p.p2p ?? {}

      const tabs = [
        { id: 'auto', label: t('provTabAuto'), sub: t('provTabAutoSub') },
        { id: 'tailscale', label: 'Tailscale', sub: ts.connected ? t('providerConnected') : (ts.installed === false ? t('providerNotInstalledShort') : t('providerStopped')) },
        { id: 'relay', label: t('provTabRelay'), sub: status?.settings?.relayUrl ? t('provTabRelayConfigured') : t('provTabRelayEmpty') },
      ]

      // Compact status dot color by semantic state
      const stateDot = (color) => h('span', { style: { width: 7, height: 7, borderRadius: 999, background: color, display: 'inline-block', flex: '0 0 auto' } })
      const dotOk = '#16a34a', dotWarn = '#d97706', dotIdle = '#9ca3af'

      const pill = (text, tone = 'muted') => {
        const styleMap = {
          ok: { color: T.ok, borderColor: 'rgba(22,163,74,.28)', background: 'rgba(22,163,74,.07)' },
          warn: { color: T.warn, borderColor: 'rgba(217,119,6,.3)', background: 'rgba(217,119,6,.08)' },
          err: { color: T.err, borderColor: 'rgba(207,34,46,.3)', background: 'rgba(207,34,46,.07)' },
          muted: {},
        }
        return h('span', { style: { ...S.pill, ...(styleMap[tone] || {}) } }, text)
      }

      const infoCell = (label, value, mono = false) => h('div', { key: label, style: { minWidth: 0 } },
        h('div', { style: { fontSize: 11, color: T.sub, marginBottom: 2 } }, label),
        h('div', { style: { fontSize: 12.5, fontWeight: 500, color: T.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontFamily: mono ? 'ui-monospace, SFMono-Regular, Menlo, monospace' : 'inherit' }, title: typeof value === 'string' ? value : undefined }, value ?? '—'),
      )

      const gatewayHint = () => null

      const renderTailscalePanel = () => {
        const installed = ts.installed !== false
        const connected = ts.connected === true
        const mode = ts.mode ?? 'direct'
        const funnelBusy = busy === 'funnel'
        return h('div', null,
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
            h('div', { style: { width: 32, height: 32, borderRadius: 8, background: '#0f172a', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700, fontSize: 13 } }, 'TS'),
            h('div', null,
              h('div', { style: { fontWeight: 600, fontSize: 13.5 } }, 'Tailscale'),
              h('div', { style: { fontSize: 11.5, color: T.sub, marginTop: 2 } }, installed ? `v${ts.version || '?'}${ts.hostname ? ` · ${ts.hostname}` : ''}` : t('tsNotInstalledSub')),
            ),
            h('span', { style: { flex: 1 } }),
            h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: connected ? '#0f9d58' : T.sub } },
              stateDot(connected ? dotOk : (ts.backendState === 'NeedsLogin' || ts.backendState === 'Stopped' ? dotWarn : dotIdle)),
              connected ? t('providerConnected') : (installed ? (ts.backendState === 'NeedsLogin' ? t('providerNotLoggedIn') : t('providerStopped')) : t('providerNotInstalledShort')),
            ),
          ),
          ts.error ? h('div', { style: { ...S.small, color: T.err, marginTop: 8 } }, ts.error) : null,
          !installed ? h('div', { style: { marginTop: 12, padding: '12px', borderRadius: 10, background: T.layer1, border: `1px dashed ${T.border}` } },
            h('p', { style: { ...S.hint, margin: 0 } }, t('tsInstallHint')),
            h('div', { style: { ...S.row, marginTop: 10 } },
              h(Btn, { variant: 'primary', style: S.btnSmall, onClick: () => window.open(ts.downloadUrl || 'https://tailscale.com/download', '_blank', 'noopener') }, t('tsDownloadBtn')),
              h(Btn, { style: S.btnSmall, disabled: busy !== '', onClick: () => void load() }, t('providerRefreshBtn')),
            ),
          ) : h(React.Fragment, null,
            // Status metrics strip
            h('div', { style: { marginTop: 12, padding: '10px 12px', borderRadius: 9, background: T.layer1, border: `1px solid ${T.border}` } },
              h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '10px 20px' } },
                infoCell(t('tsIpv4Label'), ts.ipv4 || '—', true),
                infoCell(t('tsTailnetLabel'), ts.tailnet || ts.dnsName || '—'),
                infoCell(t('tsPeersLabel'), `${ts.peersOnline ?? 0} / ${ts.peersTotal ?? 0}`),
                infoCell(t('tsDirectAddrLabel'), ts.ipv4Url || '—', true),
              ),
            ),
            // Mode selector: Direct mesh (recommended) vs Funnel
            h('div', { style: { marginTop: 12 } },
              h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                h('span', { style: { fontSize: 12, fontWeight: 600 } }, t('tsModeLabel')),
                h('div', { style: { display: 'inline-flex', background: T.layer1, border: `1px solid ${T.border}`, borderRadius: 8, padding: 2 } },
                  [
                    { id: 'direct', text: t('tsModeDirect') },
                    { id: 'funnel', text: t('tsModeFunnel') },
                  ].map((item) => h('button', {
                    key: item.id, type: 'button',
                    onClick: () => { if (mode !== item.id) void act('tsMode', 'provider/tailscale/mode', { mode: item.id }) },
                    style: { border: 'none', borderRadius: 6, padding: '4px 11px', fontSize: 11.5, fontWeight: mode === item.id ? 600 : 500, cursor: 'pointer', background: mode === item.id ? T.text : 'transparent', color: mode === item.id ? T.base : T.sub },
                  }, item.text)),
                ),
                mode === 'direct' && ts.connected === true && ts.ipv4 ? pill(t('tsDirectReady'), 'ok') : (mode === 'direct' && ts.connected === false && ts.ipv4 ? pill(t('tsPendingStart'), 'warn') : null),
              ),
              h('p', { style: { ...S.hint, marginTop: 6, fontSize: 11.5 } }, mode === 'direct' ? t('tsModeDirectHint') : t('tsModeFunnelHint')),
            ),
            mode === 'funnel' ? h('div', { style: { marginTop: 10, padding: '10px 12px', borderRadius: 9, background: T.layer1, border: `1px solid ${T.border}` } },
              h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                h('strong', { style: { fontSize: 12 } }, t('tsFunnelTitle')),
                ts.funnelActive ? pill(t('tsFunnelOn'), 'ok') : pill(t('tsFunnelOff'), 'warn'),
                h('span', { style: { flex: 1 } }),
                !ts.funnelActive
                  ? h(Btn, { variant: 'primary', style: S.btnSmall, disabled: busy !== '' || !connected, onClick: () => void act('funnel', 'provider/tailscale/funnel', { enable: true }) }, funnelBusy ? t('providerWorking') : t('tsEnableFunnel'))
                  : h(Btn, { style: S.btnSmall, disabled: busy !== '', onClick: () => void act('funnel', 'provider/tailscale/funnel', { enable: false }) }, t('tsDisableFunnel')),
                h(Btn, { style: S.btnSmall, onClick: () => window.open(ts.aclUrl || 'https://login.tailscale.com/admin/acls/file', '_blank', 'noopener') }, t('tsOpenAclConsole')),
              ),
              ts.funnelPublicUrl ? h('div', { style: { ...S.small, marginTop: 6, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' } }, ts.funnelPublicUrl) : null,
              h('p', { style: { ...S.hint, marginTop: 6, marginBottom: 0, fontSize: 11.5 } }, t('tsFunnelHelp')),
            ) : null,
            // Connection controls
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, marginTop: 12, flexWrap: 'wrap' } },
              !connected ? h('input', { style: { ...S.input, flex: '1 1 220px', minWidth: 0 }, type: 'password', value: tsKey, placeholder: t('tsAuthKeyPlaceholder'), onChange: (e) => setTsKey(e.target.value) }) : null,
              connected
                ? h(Btn, { style: S.btnSmall, disabled: busy !== '', onClick: () => setConfirmAsk({ title: t('tsStopConfirmTitle'), description: t('tsStopConfirm'), confirmLabel: t('providerStop'), run: () => act('tsDisconnect', 'provider/tailscale/disconnect') }) }, busy === 'tsDisconnect' ? t('providerWorking') : t('providerStop'))
                : h(Btn, { variant: 'primary', style: S.btnSmall, disabled: busy !== '', onClick: () => void act('tsConnect', 'provider/tailscale/connect', { authKey: tsKey }) }, busy === 'tsConnect' ? t('providerWorking') : (ts.backendState === 'NeedsLogin' ? t('tsLoginBtn') : t('providerConnect'))),
              !connected && ts.authUrl ? h(Btn, { style: S.btnSmall, onClick: () => window.open(ts.authUrl, '_blank', 'noopener') }, t('tsOpenAuthLink')) : null,
              h(Btn, { style: S.btnSmall, onClick: () => window.open(ts.adminUrl || 'https://login.tailscale.com/admin/machines', '_blank', 'noopener') }, t('tsOpenAdmin')),
            ),
            ts.authUrl && !connected ? h('p', { style: { ...S.small, marginTop: 6, color: T.warn } }, t('tsAuthPendingHint')) : null,
          ),
        )
      }

      const renderRelayPanel = () => h('div', null,
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
          h('strong', { style: { fontSize: 13.5 } }, t('selfRelay')),
          status?.settings?.relayUrl === '' ? pill(t('relayUnset')) : (status?.relay?.online === true ? pill(t('relayOnline'), 'ok') : pill(t('relayOffline'), 'warn')),
        ),
        h('p', { style: { ...S.hint, marginTop: 6 } }, t('relayHint')),
        h('div', { style: { ...S.grid2, marginTop: 10 } },
          h('div', { style: S.field },
            h('label', { style: S.label }, t('selfRelayUrl')),
            h('input', { style: S.input, value: relayUrl, placeholder: t('relayPlaceholder'), onChange: (e) => setRelayUrl(e.target.value) }),
          ),
          h('div', { style: S.field },
            h('label', { style: S.label }, t('relayToken')),
            h('input', { ref: relayTokenInputRef, style: S.input, type: 'password', placeholder: t('relayTokenPlaceholder'), defaultValue: '' }),
          ),
        ),
        h('div', { style: S.row },
          h(Btn, { variant: 'primary', style: S.btnSmall, disabled: busy !== '', onClick: () => void saveRelay() }, busy === 'saveRelay' ? t('providerWorking') : t('save')),
          kind !== 'relay' ? h(Btn, { style: S.btnSmall, disabled: busy !== '', onClick: () => void act('select', 'provider/select', { kind: 'relay' }) }, t('provUseRelayBtn')) : pill(t('provRelayActive'), 'ok'),
        ),
        status?.relay?.lastError ? h('div', { style: { ...S.small, color: T.err, marginTop: 8 } }, status.relay.lastError) : null,
      )

      return h(React.Fragment, null,
        h('div', { style: S.card },
          // Header row: title + active transport summary badge
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 12 } },
            h('h2', { style: { ...S.sectionTitle, margin: 0 } }, t('providerCardTitle')),
            h('span', { style: { flex: 1 } }),
            p2p.active > 0 ? pill(`${t('p2pActiveCount', { n: p2p.active })}`, 'ok') : pill(t('p2pStandby'), 'muted'),
            h('span', { style: { fontSize: 11.5, color: T.sub } }, t('provActiveLabel'), ' ', h('b', { style: { color: T.text, fontWeight: 600 } }, p.providerName || t('provTabAuto')), kind === 'auto' && p.effectiveProviderLabel ? h('span', { style: { marginLeft: 4, color: T.ok } }, `(${p.effectiveProviderLabel})`) : null),
          ),

          // Segmented selector — 4 clean segments on one row
          h('div', { role: 'tablist', 'aria-label': t('providerCardTitle'), style: { display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 4, background: T.layer1, border: `1px solid ${T.border}`, borderRadius: 11, padding: 4 } },
            tabs.map((tab) => {
              const active = kind === tab.id
              const tabDot = tab.id === 'tailscale' ? (ts.connected ? dotOk : dotIdle) : tab.id === 'relay' ? (status?.settings?.relayUrl && status?.relay?.online ? dotOk : dotIdle) : (p2p.active > 0 ? dotOk : T.brand)
              return h('button', {
                key: tab.id, type: 'button', role: 'tab', 'aria-selected': active ? 'true' : 'false',
                disabled: busy === 'select',
                onClick: () => { if (!active) void act('select', 'provider/select', { kind: tab.id }) },
                style: {
                  display: 'flex', flexDirection: 'column', alignItems: 'flex-start', justifyContent: 'center', gap: 2,
                  padding: '8px 11px', borderRadius: 8, border: active ? `1px solid ${T.border}` : '1px solid transparent',
                  background: active ? T.base : 'transparent', cursor: busy === 'select' ? 'wait' : 'pointer',
                  boxShadow: active ? '0 1px 3px rgba(0,0,0,.06)' : 'none', textAlign: 'left', minWidth: 0,
                  color: active ? T.text : T.sub,
                },
              },
              h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5, fontWeight: active ? 600 : 500, whiteSpace: 'nowrap' } },
                stateDot(tabDot), tab.label),
              h('span', { style: { fontSize: 10.5, color: T.sub, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '100%' } }, tab.sub),
              )
            }),
          ),

          // Transport path summary bar (one line, no wall of text)
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginTop: 10, fontSize: 11.5, color: T.sub } },
            h('span', { style: { fontWeight: 600, color: T.text } }, t('provPathLabel')),
            (p.transportOrder ?? ['p2p']).map((step, i, arr) => h(React.Fragment, { key: `${step}-${i}` },
              h('span', { style: { color: i === 0 ? T.brand : T.sub, fontWeight: i === 0 ? 600 : 400 } }, t(`transportStep_${step}`)),
              i < arr.length - 1 ? h('span', { style: { opacity: 0.5 } }, '→') : null,
            )),
          ),

          // Active provider detail panel (only the selected one renders)
          h('div', { role: 'tabpanel', style: { marginTop: 12, borderTop: `1px solid ${T.border}`, paddingTop: 14 } },
            kind === 'tailscale' ? renderTailscalePanel()
              : kind === 'relay' ? renderRelayPanel()
              : h('div', null,
                  h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(250px, 1fr))', gap: 10 } },
                    // Compact summary tile for Tailscale in Auto mode
                    h('div', { style: { padding: '10px 12px', borderRadius: 9, background: T.layer1, border: `1px solid ${T.border}` } },
                      h('div', { style: { display: 'flex', alignItems: 'center', gap: 6 } },
                        stateDot(ts.connected ? dotOk : dotIdle),
                        h('strong', { style: { fontSize: 12.5 } }, 'Tailscale'),
                        h('span', { style: { fontSize: 11, color: T.sub } }, ts.connected ? t('providerConnected') : t('providerStopped')),
                        h('span', { style: { flex: 1 } }),
                        h('button', { type: 'button', onClick: () => void act('select', 'provider/select', { kind: 'tailscale' }), style: { background: 'none', border: 'none', color: T.brand, cursor: 'pointer', fontSize: 11.5 } }, t('provManageBtn')),
                      ),
                      h('div', { style: { fontSize: 11.5, color: T.sub, marginTop: 6 } },
                        ts.connected ? `${t('tsIpv4Label')}: ${ts.ipv4} · ${t('tsDirectShortOk')}` : t('tsAutoIdleHint'),
                      ),
                    ),
                  ),
                  h('p', { style: { ...S.hint, marginTop: 10, marginBottom: 0, fontSize: 11.5 } }, t('provAutoExplain')),
                ),
          ),

          // Optional manual provider URL collapsible (kept tucked away)
          kind !== 'relay' ? h('div', { style: { marginTop: 10, paddingTop: 8, borderTop: `1px solid ${T.border}` } },
            h('button', { type: 'button', onClick: () => setShowManual((v) => !v), style: { background: 'none', border: 'none', padding: 0, fontSize: 11.5, color: T.sub, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5 } },
              h('span', { style: { display: 'inline-block', transform: showManual ? 'rotate(90deg)' : 'none' } }, '▸'),
              t('providerManualUrl'),
            ),
            showManual ? h('div', { style: { marginTop: 8 } },
              h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
                h('input', { style: { ...S.input, flex: 1 }, value: manualUrl, placeholder: 'https://your-tunnel.example.com', onChange: (e) => setManualUrl(e.target.value) }),
                h(Btn, { style: S.btnSmall, disabled: busy !== '', onClick: () => void act('manual', 'provider/manual-url', { url: manualUrl }, t('providerActionDone')) }, t('save')),
              ),
              h('p', { style: { ...S.hint, marginTop: 5, marginBottom: 0, fontSize: 11 } }, t('providerManualHint')),
            ) : null,
          ) : null,
        ),
        confirmAsk === null ? null : h(ConfirmDialog, {
          request: { title: confirmAsk.title, description: confirmAsk.description, confirmLabel: confirmAsk.confirmLabel, danger: confirmAsk.danger === true, run: confirmAsk.run },
          t,
          onClose: () => setConfirmAsk(null),
        }),
      )
    }

    function SyncTab({ status, groups, t, onNotice, onRefreshStatus }) {
      const [peerId, setPeerId] = useState(status?.peers?.[0]?.id ?? '')
      const [scopes, setScopes] = useState(status?.settings?.memoryScopes ?? ['user', 'shared'])
      const [busy, setBusy] = useState('')
      const [filePeer, setFilePeer] = useState(status?.peers?.[0]?.id ?? '')
      const [workspaces, setWorkspaces] = useState([])
      const [workspaceId, setWorkspaceId] = useState('')
      // AI workspace-query state
      const [catalog, setCatalog] = useState([])
      const [catalogLoading, setCatalogLoading] = useState(false)
      const [manualQuestion, setManualQuestion] = useState('')
      const [queryResult, setQueryResult] = useState(null)
      const [activeTab, setActiveTab] = useState('query') // 'query' | 'memory' | 'files'
      const [localSessionChoice, setLocalSessionChoice] = useState('')

      useEffect(() => {
        if (peerId === '' && (status?.peers ?? []).length > 0) setPeerId(status.peers[0].id)
      }, [status?.peers?.length])

      useEffect(() => {
        if (filePeer === '') {
          setWorkspaces([])
          return
        }
        let cancelled = false
        api(`workspaces?peer=${encodeURIComponent(filePeer)}`)
          .then((data) => { if (!cancelled) setWorkspaces(data.workspaces ?? []) })
          .catch(() => { if (!cancelled) setWorkspaces([]) })
        return () => { cancelled = true }
      }, [filePeer])

      const loadCatalog = useCallback(async () => {
        setCatalogLoading(true)
        try {
          const data = await api('workspace-catalog')
          setCatalog(data.workspaces ?? [])
        } catch {
          /* keep local fallback from groups */
          const local = (groups ?? []).filter((g) => g.peer === 'local')
          setCatalog(local.flatMap((g) => (g.workspaces ?? []).map((w) => ({
            deviceName: g.device?.name ?? t('local'),
            peerRef: 'local',
            isLocal: true,
            workspaceId: w.id,
            workspaceTitle: w.title,
            path: w.path ?? '',
          }))))
        } finally {
          setCatalogLoading(false)
        }
      }, [groups, t])

      useEffect(() => { void loadCatalog() }, [loadCatalog])

      // Find currently visible main session in the native session store so we can send the prompt to it directly.
      const findCurrentLocalSessionId = useCallback(() => {
        try {
          const snap = pluginCtx?.get?.('sessions')?.list?.getSnapshot?.()
          const present = Object.values(snap?.byId ?? {}).find((row) => (row.retainedBy?.mainView ?? 0) > 0)
          return present?.id ?? ''
        } catch { return '' }
      }, [])

      const localSessions = useMemo(() => {
        const local = groups.find((group) => group.peer === 'local')
        const all = [
          ...(local?.workspaces ?? []).flatMap((workspace) => (workspace.sessions ?? []).map((session) => ({ ...session, workspace: workspace.title }))),
          ...(local?.loose ?? []).map((session) => ({ ...session, workspace: '' })),
        ]
        return all.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 40)
      }, [groups])

      const buildGuideText = useCallback((items) => {
        const localItems = items.filter((w) => w.isLocal)
        const remoteByDevice = new Map()
        for (const w of items.filter((x) => !x.isLocal)) {
          if (!remoteByDevice.has(w.deviceName)) remoteByDevice.set(w.deviceName, [])
          remoteByDevice.get(w.deviceName).push(w.workspaceTitle)
        }
        const lines = ['【可查询工作区指引】', '当我们的对话涉及以下工作区里的资料、配置、代码或服务器环境时，请直接调用 workspace_query 工具去对应工作区收集资料，不要凭猜测回答（工作区查询会在目标机器的那个工作区下自动创建一个资料收集会话并返回结果）。', '', '本机可查询的工作区：']
        if (localItems.length === 0) lines.push('- （暂无）')
        for (const w of localItems) lines.push(`- 「${w.workspaceTitle}」${w.path ? `（${w.path}）` : ''}`)
        if (remoteByDevice.size > 0) {
          lines.push('', '其他已配对电脑上的工作区（调用时指定 peerId / 设备名）：')
          for (const [dev, titles] of remoteByDevice) {
            for (const title of titles) lines.push(`- 设备「${dev}」的工作区「${title}」`)
          }
        }
        lines.push('', '示例：')
        const first = localItems[0]?.workspaceTitle
        if (first) lines.push(`- 用户说“XX环境你可以查询 ${first}”时，你就调用 workspace_query({ workspace: "${first}", query: "XX环境…" })。`)
        lines.push('- 也可以用 workspace_catalog 工具查看实时的可用工作区清单。')
        return lines.join('\n')
      }, [])

      const copyText = async (text, okText) => {
        try {
          await navigator.clipboard.writeText(text)
          onNotice({ kind: 'ok', text: okText })
        } catch {
          // Fallback textarea copy
          const ta = document.createElement('textarea')
          ta.value = text
          document.body.appendChild(ta)
          ta.select()
          try { document.execCommand('copy') } catch { /* ignore */ }
          document.body.removeChild(ta)
          onNotice({ kind: 'ok', text: okText })
        }
      }

      const sendGuideToSession = async () => {
        if (catalog.length === 0) return
        const targetSessionId = findCurrentLocalSessionId()
        if (targetSessionId === '') {
          onNotice({ kind: 'err', text: t('noCurrentSessionHint') })
          return
        }
        setBusy('sendGuide')
        try {
          await api('session/prompt', { peer: 'local', sessionId: targetSessionId, text: buildGuideText(catalog), mode: 'queue' })
          onNotice({ kind: 'ok', text: t('guideSent') })
        } catch (error) {
          onNotice({ kind: 'err', text: String(error?.message ?? error) })
        } finally {
          setBusy('')
        }
      }

      const runQueryNow = async (workspaceTitle, deviceName, explicitQuery) => {
        const q = String(explicitQuery ?? manualQuestion ?? '').trim()
        if (q === '') {
          onNotice({ kind: 'err', text: t('enterQueryFirst') })
          return
        }
        setBusy('query')
        setQueryResult(null)
        try {
          const body = { peer: 'local', workspace: workspaceTitle, query: q, timeoutMs: 200_000 }
          const data = await api('workspace/query', body, 230_000)
          setQueryResult(data)
          onNotice({ kind: 'ok', text: t('queryDone', { name: data.workspaceTitle }) })
          await loadCatalog()
        } catch (error) {
          onNotice({ kind: 'err', text: String(error?.message ?? error) })
        } finally {
          setBusy('')
        }
      }

      const toggleScope = (scope) => {
        setScopes((current) => current.includes(scope) ? current.filter((item) => item !== scope) : [...current, scope])
      }

      const runSync = async (direction) => {
        if (peerId === '') return
        setBusy('memory')
        onNotice(null)
        try {
          const result = await api('memory/sync', { peer: peerId, direction, scopes })
          onNotice({ kind: 'ok', text: t('syncDone') + ': ' + JSON.stringify(result.scopes) })
        } catch (error) {
          onNotice({ kind: 'err', text: t('syncFailed') + ': ' + String(error?.message ?? error) })
        } finally {
          setBusy('')
        }
      }

      const pullWorkspace = async () => {
        if (filePeer === '' || workspaceId === '') return
        setBusy('files')
        onNotice(null)
        try {
          const result = await api('files/pull', { peer: filePeer, workspaceId })
          onNotice({ kind: 'ok', text: t('pullDone', { files: result.files, bytes: fmtBytes(result.bytes), path: result.destination }) })
        } catch (error) {
          onNotice({ kind: 'err', text: String(error?.message ?? error) })
        } finally {
          setBusy('')
        }
      }

      const peerSelect = (value, onChange, allowEmpty = false) => h('select', {
        style: { ...S.input, padding: '0 8px' },
        value,
        onChange: (event) => onChange(event.target.value),
      },
      allowEmpty ? h('option', { value: '' }, t('selectPeer')) : null,
      (status?.peers ?? []).map((peer) => h('option', { key: peer.id, value: peer.id }, peer.name)),
      )

      const subTabs = [
        { id: 'query', label: t('wqCardTitle') },
        { id: 'memory', label: t('memory') },
        { id: 'files', label: t('filesTitle') },
      ]

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
        // Segmented sub-tabs inside Sync so only one area renders at a time (no long stacked page)
        h('div', { style: { display: 'inline-flex', alignSelf: 'flex-start', background: T.layer1, border: `1px solid ${T.border}`, borderRadius: 9, padding: 3, gap: 3 } },
          subTabs.map((st) => {
            const on = activeTab === st.id
            return h('button', {
              key: st.id, type: 'button',
              onClick: () => { onNotice(null); setActiveTab(st.id) },
              style: { border: 'none', borderRadius: 7, padding: '5px 14px', fontSize: 12.5, fontWeight: on ? 600 : 400, cursor: 'pointer', background: on ? T.text : 'transparent', color: on ? T.base : T.sub },
            }, st.label)
          }),
        ),

        activeTab === 'query' ? h(React.Fragment, null,
          h('div', { style: S.card },
            h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' } },
              h('h2', { style: S.sectionTitle }, t('wqCardTitle')),
              h(Btn, { style: S.btnSmall, disabled: catalogLoading, onClick: () => void loadCatalog() }, catalogLoading ? t('loading') : t('refresh')),
            ),
            h('p', { style: { ...S.hint, marginTop: 8 } }, t('wqExplain')),

            h('div', { style: { display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' } },
              h(Btn, { variant: 'primary', style: S.btnSmall, disabled: catalog.length === 0 || busy !== '', onClick: () => void sendGuideToSession() }, busy === 'sendGuide' ? t('providerWorking') : t('wqSendGuide')),
              h(Btn, { style: S.btnSmall, disabled: catalog.length === 0, onClick: () => void copyText(buildGuideText(catalog), t('wqCopiedGuide')) }, t('wqCopyGuide')),
            ),
            h('div', { style: { ...S.small, marginTop: 6, fontSize: 11.5 } }, t('wqSendHint')),

            // Example prompt template preview box
            h('div', { style: { marginTop: 12, padding: '10px 12px', borderRadius: 9, background: T.layer1, border: `1px solid ${T.border}`, fontSize: 12, lineHeight: 1.6, color: T.sub, whiteSpace: 'pre-wrap' } },
              buildGuideText(catalog.slice(0, 5)).split('\n').slice(0, 7).join('\n') + (catalog.length > 0 ? '\n…' : ''),
            ),

            // Available workspace list with quick one-line prompt buttons
            h('div', { style: { marginTop: 14 } },
              h('div', { style: { fontSize: 12, fontWeight: 600, marginBottom: 8 } }, t('wqAvailableList', { n: catalog.length })),
              catalog.length === 0 ? h(Empty, { title: t('noPeers'), hint: t('wqEmptyHint') }) :
                h('div', { style: { border: `1px solid ${T.border}`, borderRadius: 9, overflow: 'hidden' } },
                  catalog.slice(0, 30).map((w, idx) => h('div', {
                    key: `${w.deviceName}:${w.workspaceId}`,
                    style: { display: 'flex', alignItems: 'center', gap: 10, padding: '8px 11px', fontSize: 12, background: idx % 2 === 0 ? 'transparent' : T.layer1, borderTop: idx === 0 ? 'none' : `1px solid ${T.border}` },
                  },
                  h('span', { style: { ...S.pill, fontSize: 10.5, flex: '0 0 auto' } }, w.isLocal ? t('local') : w.deviceName),
                  h('strong', { style: { fontWeight: 600, flex: '0 0 auto' } }, w.workspaceTitle),
                  h('span', { style: { flex: 1, color: T.sub, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 11, minWidth: 0 } }, w.path),
                  h(Btn, {
                    style: S.btnSmall,
                    onClick: () => void copyText(
                      w.isLocal
                        ? `关于「${w.workspaceTitle}」里的资料，你可以调用 workspace_query({ workspace: "${w.workspaceTitle}", peerId: "local", query: "..." }) 去这个工作区查一下。`
                        : `关于「${w.deviceName}」上「${w.workspaceTitle}」里的资料，你可以调用 workspace_query({ workspace: "${w.workspaceTitle}", peerId: "${w.deviceName}", query: "..." }) 去查一下。`,
                      t('wqCopiedOne', { name: w.workspaceTitle }),
                    ),
                  }, t('wqCopyOne')),
                  h(Btn, {
                    style: S.btnSmall,
                    disabled: busy !== '',
                    title: t('wqQuickTest'),
                    onClick: () => {
                      const sel = document.getElementById('dsb-wq-manual-ws')
                      if (sel) sel.value = w.workspaceTitle
                      const el = document.getElementById('dsb-wq-manual-q')
                      if (el) el.focus()
                      onNotice({ kind: 'ok', text: t('wqFillBelow', { name: w.workspaceTitle }) })
                    },
                  }, t('wqTestBtn')),
                )),
              ),
            ),
          ),

          // Optional manual one-shot query preview (for user to try a query without AI)
          h('div', { style: S.card },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
              h('h2', { style: S.sectionTitle }, t('wqManualTitle')),
              h('span', { style: S.small }, t('wqManualSub')),
            ),
            h('div', { style: { ...S.grid2, marginTop: 10 } },
              h('div', { style: S.field },
                h('label', { style: S.label }, t('wqManualWsLabel')),
                h('select', { id: 'dsb-wq-manual-ws', style: S.input, defaultValue: catalog[0]?.workspaceTitle ?? '' },
                  catalog.map((w) => h('option', { key: `${w.deviceName}:${w.workspaceId}`, value: w.workspaceTitle }, `${w.isLocal ? '' : w.deviceName + ' · '}${w.workspaceTitle}`)),
                ),
              ),
              h('div', { style: S.field },
                h('label', { style: S.label }, t('wqManualQLabel')),
                h('input', { id: 'dsb-wq-manual-q', style: S.input, value: manualQuestion, placeholder: t('wqManualQPlaceholder'), onChange: (e) => setManualQuestion(e.target.value) }),
              ),
            ),
            h('div', { style: { ...S.row, marginTop: 10 } },
              h(Btn, {
                variant: 'primary', style: S.btnSmall, disabled: busy !== '',
                onClick: () => {
                  const wsTitle = document.getElementById('dsb-wq-manual-ws')?.value || catalog[0]?.workspaceTitle || ''
                  const q = manualQuestion.trim()
                  if (!wsTitle || q === '') { onNotice({ kind: 'err', text: t('enterQueryFirst') }); return }
                  void runQueryNow(wsTitle, '本机', q)
                },
              }, busy === 'query' ? t('wqQuerying') : t('wqRunBtn')),
              busy === 'query' ? h('span', { style: S.small }, t('wqQueryingHint')) : null,
            ),
            queryResult === null ? null : h('div', { style: { marginTop: 12, padding: '12px', borderRadius: 9, background: T.layer1, border: `1px solid ${T.border}` } },
              h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 12 } },
                h('strong', null, queryResult.workspaceTitle),
                queryResult.partial ? h('span', { style: { ...S.pill, color: T.warn } }, t('wqPartial')) : h('span', { style: { ...S.pill, color: T.ok } }, t('wqComplete')),
                h('span', { style: S.small }, `${(Number(queryResult.durationMs || 0) / 1000).toFixed(1)}s`),
                h('span', { style: { flex: 1 } }),
                h(Btn, { style: S.btnSmall, onClick: () => openSessionInDsh(queryResult.sessionId) }, t('wqOpenSession')),
              ),
              h('pre', { style: { margin: '8px 0 0', whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontFamily: 'inherit', fontSize: 12.5, lineHeight: 1.65, color: T.text } }, queryResult.answer),
            ),
          ),
        ) : null,

        activeTab === 'memory' ? h('div', { style: S.card },
          h('h2', { style: S.sectionTitle }, t('memory')),
          h('p', { style: S.hint }, status?.memory?.available ? t('memoryAvailable') : t('memoryMissing')),
          (status?.peers ?? []).length === 0
            ? h('div', { style: { marginTop: 10 } }, h(Empty, { title: t('noPeers'), hint: t('noPeersHint') }))
            : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10, marginTop: 12 } },
                h('div', { style: S.grid2 },
                  h('div', { style: S.field },
                    h('label', { style: S.label }, t('selectPeer')),
                    peerSelect(peerId, setPeerId),
                  ),
                  h('div', { style: S.field },
                    h('label', { style: S.label }, t('memoryScopes')),
                    h('div', { style: S.row },
                      ['user', 'shared'].map((scope) => h('label', { key: scope, style: { ...S.pill, cursor: 'pointer', background: scopes.includes(scope) ? T.layer2 : T.base } },
                        h('input', { type: 'checkbox', checked: scopes.includes(scope), onChange: () => toggleScope(scope) }),
                        scope === 'user' ? t('scopeUser') : t('scopeShared'),
                      )),
                    ),
                  ),
                ),
                h('div', { style: S.row },
                  h(Btn, { variant: 'primary', style: S.btnSmall, onClick: () => void runSync('pull'), disabled: busy !== '' || !status?.memory?.available }, busy === 'memory' ? t('syncing') : t('pullMemory')),
                  h(Btn, { style: S.btnSmall, onClick: () => void runSync('push'), disabled: busy !== '' || !status?.memory?.available }, busy === 'memory' ? t('syncing') : t('pushMemory')),
                ),
              ),
        ) : null,

        activeTab === 'files' ? h('div', { style: S.card },
          h('h2', { style: S.sectionTitle }, t('filesTitle')),
          h('p', { style: S.hint }, t('filesHint')),
          h('div', { style: { ...S.grid2, marginTop: 12 } },
            h('div', { style: S.field },
              h('label', { style: S.label }, t('selectPeer')),
              peerSelect(filePeer, setFilePeer, true),
            ),
            h('div', { style: S.field },
              h('label', { style: S.label }, t('targetWorkspace')),
              h('select', {
                style: { ...S.input, padding: '0 8px' },
                value: workspaceId,
                onChange: (event) => setWorkspaceId(event.target.value),
              },
              h('option', { value: '' }, t('pickWorkspace')),
              workspaces.map((workspace) => h('option', { key: workspace.id, value: workspace.id }, workspace.title)),
              ),
            ),
          ),
          h(Btn, { variant: 'primary', style: S.btnSmall, onClick: () => void pullWorkspace(), disabled: busy !== '' || filePeer === '' || workspaceId === '' }, busy === 'files' ? t('pulling') : t('pull')),
        ) : null,
      )
    }

    /** Locale hook — falls back to the document language when the service is unavailable. */
    function useLocale() {
      const [locale, setLocale] = useState(() => document.documentElement.lang || 'zh')
      useEffect(() => {
        // The Host page sets <html lang> and the locale service updates it.
        const observer = new MutationObserver(() => setLocale(document.documentElement.lang || 'zh'))
        observer.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] })
        return () => observer.disconnect()
      }, [])
      return locale
    }

    function openSessionInDsh(sessionId) {
      try {
        pluginCtx?.uiWorkspace?.openSession?.(sessionId)
      } catch {
        /* no-op */
      }
    }

    function openWorkspaceInDsh(workspaceId) {
      try {
        void pluginCtx?.uiWorkspace?.openWorkspace?.(workspaceId)
      } catch {
        /* no-op */
      }
    }

    /** 16px glyph for the Session island: two computers exchanging a call. */
    function CallActivityIcon() {
      return h('svg', {
        width: 16,
        height: 16,
        viewBox: '0 0 16 16',
        fill: 'none',
        'aria-hidden': 'true',
        style: { display: 'block' },
      },
      h('rect', { x: 1.6, y: 2.4, width: 6, height: 4.2, rx: 1, stroke: 'currentColor', strokeWidth: 1.2 }),
      h('rect', { x: 8.4, y: 9.4, width: 6, height: 4.2, rx: 1, stroke: 'currentColor', strokeWidth: 1.2 }),
      h('path', {
        d: 'M6.4 6.5 L10.1 9.3 M10.1 9.3 L8.4 9.1 M10.1 9.3 L9.8 7.6',
        stroke: 'currentColor',
        strokeWidth: 1.2,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
      }))
    }

    return {
      inject: ['slots', 'locale', 'layout', 'workspaces', 'uiWorkspace'],
      apply(ctx) {
        pluginCtx = ctx
        const dict = { zh: ZH, en: EN }
        const t = ctx.locale.bind(NS)
        ctx.effect(() => ctx.locale.register(NS, dict), 'device-bridge: dictionaries')
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: 'device-bridge',
          locale: NS,
        }, DevicesPage))
        ctx.slots.inject('sidebar.workspaces', () => ctx.slots.register({
          name: 'sidebar.workspaces',
          priority: -101,
          locale: NS,
        }, SidebarBridge))
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: 'device-bridge',
          order: 60,
          label: () => t('nav'),
          locale: NS,
        }, Icon))
        // 「调用对方」 in the Session panel on the right (dsh-client-ui-session-panel).
        // Optional service: profiles without the panel simply skip this section.
        ctx.inject(['sessionPanelActivities'], (scope) => {
          ctx.slots.inject('conversation.session.panel.activity.icon', () => ctx.slots.register({
            name: 'conversation.session.panel.activity.icon',
            key: CALL_ACTIVITY_ID,
          }, CallActivityIcon))
          scope.effect(() => scope.sessionPanelActivities.register({
            id: CALL_ACTIVITY_ID,
            // After 「环境」(0), before 「子智能体」(200): when the agent reaches another
            // computer for this session, that is the first thing to show.
            order: 150,
            title: () => t('callsSection'),
            observe: (sessionId) => ({
              getSnapshot: () => callActivityItems(sessionId, t),
              subscribe: (listener) => callActivityStore.subscribe(listener),
            }),
          }), 'device-bridge: calls session-panel activity')
        })
      },
    }
  },
})
