/**
 * Model-facing tools over the bridge. They are thin wrappers around the same
 * operations the page uses, so an agent can say "继续公司那台电脑上的会话"
 * without a human clicking through the panel.
 */

import { runWithToolSession } from './bridge.js'

const outputSchema = (properties, required = []) => ({
  type: 'object',
  additionalProperties: true,
  properties,
  required,
})

function renderJson(value) {
  return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
}

function stripRequired(parameters) {
  const out = {}
  for (const [key, value] of Object.entries(parameters)) out[key] = value
  return out
}

export function registerTools(ctx, bridge, logger = console) {
  ctx.inject(['tools'], (toolsCtx) => {
    const register = (tool) => toolsCtx.effect(() => toolsCtx.tools.register(tool), `device-bridge: tool ${tool.name}`)
    const required = (parameters, keys) => ({
      type: 'object',
      additionalProperties: false,
      properties: stripRequired(parameters),
      required: keys,
    })
    const tool = (name, description, parameters, execute) => ({
      name,
      description,
      parameters: required(parameters, parameters.__required ?? []),
      output: {
        schema: outputSchema({ result: { type: 'object' } }, ['result']),
        render: (_args, value) => renderJson(value),
      },
      async execute(args, exec) {
        const run = () => execute(args ?? {}, exec)
        const sessionId = exec?.agent?.id
        const result = typeof sessionId === 'string' && sessionId !== ''
          ? await runWithToolSession(sessionId, run)
          : await run()
        return { result }
      },
    })
    // remove the helper key before the schema is sent
    const clean = (def) => {
      const { __required, ...params } = def.parameters.properties ?? {}
      return { ...def, parameters: { ...def.parameters, properties: params } }
    }

    register(clean(tool(
      'device_list',
      'List the computers paired with this DSH installation, their online state, fingerprint and last-seen time. Use it before addressing another device.',
      {},
      async () => bridge.status(),
    )))

    register(clean(tool(
      'device_workspaces',
      'List the workspaces and sessions on a paired device. Pass peerId from device_list; omit it to merge this machine with every paired device.',
      {
        peerId: { type: 'string', description: 'Paired device id; omit to include every device.' },
        __required: [],
      },
      async ({ peerId }) => {
        if (peerId === undefined || peerId === '') {
          const local = await bridge.localWorkspaces()
          const peers = []
          for (const peer of bridge.store.peers) {
            try {
              peers.push({ id: peer.id, name: peer.name, ...(await bridge.call(peer.id, 'workspaces.list', {}, 20_000)) })
            } catch (error) {
              peers.push({ id: peer.id, name: peer.name, error: String(error?.message ?? error) })
            }
          }
          return { local, peers }
        }
        return bridge.call(peerId, 'workspaces.list', {}, 20_000)
      },
    )))

    register(clean(tool(
      'device_prompt',
      'Send one prompt into an existing session on a paired device and let that machine run it. Use device_workspaces first to find the session id.',
      {
        peerId: { type: 'string', description: 'Paired device id.' },
        sessionId: { type: 'string', description: 'Session id on that device.' },
        text: { type: 'string', description: 'Prompt text.' },
        mode: { type: 'string', enum: ['queue', 'steer'], description: 'queue waits for the current turn; steer interrupts it.' },
        __required: ['peerId', 'sessionId', 'text'],
      },
      async ({ peerId, sessionId, text, mode }) => bridge.call(peerId, 'sessions.prompt', { sessionId, text, mode }, 45_000),
    )))

    register(clean(tool(
      'device_handoff',
      'Hand the recent context of one local session to a new session on a paired device, so that machine can take over. Provide the target workspace id from device_workspaces.',
      {
        peerId: { type: 'string', description: 'Paired device id.' },
        sessionId: { type: 'string', description: 'Local session id to carry over.' },
        workspaceId: { type: 'string', description: 'Target workspace id on the peer.' },
        instruction: { type: 'string', description: 'Optional extra instruction for the receiving session.' },
        __required: ['peerId', 'sessionId', 'workspaceId'],
      },
      async ({ peerId, sessionId, workspaceId, instruction }) => bridge.handoff(peerId, sessionId, workspaceId, instruction ?? ''),
    )))

    register(clean(tool(
      'device_memory_sync',
      'Sync dsh-engram memory between this machine and a paired device. direction=pull brings the peer memory here; push sends this machine memory there.',
      {
        peerId: { type: 'string', description: 'Paired device id.' },
        direction: { type: 'string', enum: ['pull', 'push'], description: 'Transfer direction.' },
        scopes: { type: 'array', items: { type: 'string', enum: ['user', 'shared'] }, description: 'Memory scopes; defaults to the configured scopes.' },
        __required: ['peerId', 'direction'],
      },
      async ({ peerId, direction, scopes }) => (direction === 'push'
        ? bridge.pushMemory(peerId, scopes ?? bridge.store.settings.memoryScopes)
        : bridge.pullMemory(peerId, scopes ?? bridge.store.settings.memoryScopes)),
    )))

    register(clean(tool(
      'workspace_query',
      'Ask a specific workspace on this machine OR a paired device to research a question. Creates a new read-only research session inside that workspace on the target machine, waits for its agent to inspect the files/configs and report back, and returns its answer directly. Use when the user says things like "服务器环境你可以查询 工作区 其他" or asks you to check material in another workspace/device.',
      {
        workspace: { type: 'string', description: 'Workspace title (or unique part of it) to query, e.g. "工作区 其他".' },
        query: { type: 'string', description: 'The specific question or materials to investigate, e.g. "查询服务器环境信息（IP、SSH、服务部署情况）".' },
        peerId: { type: 'string', description: 'Optional target device id or device name (from device_list). Omit or pass "local" to query a workspace on THIS computer; pass another paired computer to have THAT computer query its workspace.' },
        timeoutMs: { type: 'number', description: 'Optional max wait in ms (default 240000, max 600000).' },
        __required: ['workspace', 'query'],
      },
      async ({ workspace, query, peerId, timeoutMs }) => bridge.workspaceQuery({ workspace, query, peerId, timeoutMs }),
    )))

    register(clean(tool(
      'workspace_catalog',
      'List workspaces available for workspace_query on this machine and online paired computers, with their titles and owning device names.',
      {},
      async () => bridge.workspaceCatalog(),
    )))

    register(clean(tool(
      'device_pull_workspace',
      'Copy a remote workspace into this machine under $DSH_HOME/device-bridge/mirrors. Returns the local directory, file count and bytes.',
      {
        peerId: { type: 'string', description: 'Paired device id.' },
        workspaceId: { type: 'string', description: 'Workspace id on that device.' },
        __required: ['peerId', 'workspaceId'],
      },
      async ({ peerId, workspaceId }) => bridge.pullWorkspace(peerId, workspaceId),
    )))
  })
}
