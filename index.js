/**
 * dsh-device-bridge — Host half.
 *
 * One plugin row owns:
 *   • the device identity and paired-peer store;
 *   • a LAN peer listener and a relay long-poll client;
 *   • the same-origin control API used by the Client panel;
 *   • optional model tools for cross-device work.
 */

import { BridgeStore } from './src/store.js'
import { DeviceBridge } from './src/bridge.js'
import { registerRoutes } from './src/routes.js'
import { NativeWebProxy } from './src/web-proxy.js'
import { registerTools } from './src/tools.js'

export const name = 'dsh-device-bridge'

/** These services are part of every normal DSH Web profile. */
export const inject = ['webServer', 'sessionQuery', 'sessionController', 'workspaceRegistry', 'tools']

export function apply(ctx, config = {}) {
  const logger = ctx.logger ?? console
  const store = new BridgeStore(config.dataDir)
  const bridge = new DeviceBridge(ctx, store, logger)

  ctx.effect(() => () => {
    void bridge.dispose()
  }, 'device-bridge: runtime')

  bridge.start().catch((error) => {
    logger.error?.(`[device-bridge] failed to start peer listener: ${error?.stack ?? error}`)
  })

  // Native-page proxy: the peer's own DSH Web UI served on a local origin.
  const webProxy = new NativeWebProxy({ bridge, logger })
  ctx.effect(() => () => { webProxy.stop() }, 'device-bridge: native page proxy')
  webProxy.start().catch((error) => {
    logger.warn?.(`[device-bridge] native page proxy unavailable: ${error?.message ?? error}`)
  })

  registerRoutes(ctx, bridge, logger, webProxy)
  registerTools(ctx, bridge, logger)
}
