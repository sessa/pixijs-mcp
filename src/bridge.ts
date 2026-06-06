import CDP from 'chrome-remote-interface'
import { AGENT_VERSION, AgentMethod, buildAgentSource } from './agent.js'

let client: CDP.Client | null = null
let runtimeDomain: CDP.Client['Runtime'] | null = null
let agentReady = false

const CDP_HOST = process.env.CDP_HOST ?? 'localhost'
const CDP_PORT = parseInt(process.env.CDP_PORT ?? '9222', 10)

// Optional substring used to select which browser tab to attach to. When unset
// we attach to the first regular page tab (skipping devtools/extension pages).
const TARGET_URL_PATTERN = process.env.PIXI_URL ?? ''

function isUsablePage(t: CDP.Target): boolean {
  if (t.type !== 'page') return false
  const url = t.url ?? ''
  if (url.startsWith('devtools://')) return false
  if (url.startsWith('chrome://')) return false
  if (url.startsWith('chrome-extension://')) return false
  return true
}

async function findTarget(): Promise<CDP.Target | null> {
  const targets = await CDP.List({ host: CDP_HOST, port: CDP_PORT })
  if (TARGET_URL_PATTERN) {
    return (
      targets.find(
        (t: CDP.Target) => t.type === 'page' && t.url?.includes(TARGET_URL_PATTERN),
      ) ?? null
    )
  }
  return targets.find(isUsablePage) ?? null
}

export async function connect(): Promise<void> {
  if (client) return

  const target = await findTarget()
  if (!target) {
    const hint = TARGET_URL_PATTERN
      ? `matching "${TARGET_URL_PATTERN}"`
      : '(no PIXI_URL set, looked for any page tab)'
    throw new Error(
      `No browser tab found ${hint}. Make sure your PixiJS app is open in a ` +
        `Chrome instance launched with --remote-debugging-port=${CDP_PORT}.`,
    )
  }

  client = await CDP({ host: CDP_HOST, port: CDP_PORT, target: target.id })
  runtimeDomain = client.Runtime
  await runtimeDomain.enable()
}

export async function disconnect(): Promise<void> {
  if (client) {
    await client.close()
    client = null
    runtimeDomain = null
    agentReady = false
  }
}

export async function evaluate<T = unknown>(expression: string): Promise<T> {
  if (!client || !runtimeDomain) {
    await connect()
  }

  try {
    const result = await runtimeDomain!.evaluate({
      expression,
      returnByValue: true,
      awaitPromise: true,
    })

    if (result.exceptionDetails) {
      const msg =
        result.exceptionDetails.exception?.description ??
        result.exceptionDetails.text ??
        'Unknown evaluation error'
      throw new Error(`JS evaluation error: ${msg}`)
    }

    return result.result.value as T
  } catch (err: unknown) {
    if (
      err instanceof Error &&
      (err.message.includes('not connected') ||
        err.message.includes('WebSocket') ||
        err.message.includes('ECONNREFUSED'))
    ) {
      client = null
      runtimeDomain = null
      agentReady = false
      await connect()
      return evaluate<T>(expression)
    }
    throw err
  }
}

/**
 * Install the page-side agent (window.__PIXI_MCP__) exactly once per page.
 */
async function ensureAgent(): Promise<void> {
  if (agentReady) return
  await evaluate(buildAgentSource(process.env.PIXI_APP_EXPR))
  agentReady = true
}

/**
 * Call a named method on the page-side agent, passing arguments as JSON data.
 * The method name comes from this codebase's fixed set and the args are
 * JSON-serialized, so no request data is ever interpolated into page code.
 * Transparently re-injects the agent if the page reloaded out from under us.
 */
export async function call<T = unknown>(
  method: AgentMethod,
  args: Record<string, unknown> = {},
): Promise<T> {
  await connect()
  await ensureAgent()

  const argsJson = JSON.stringify(args)
  const methodJson = JSON.stringify(method)
  const guarded = `(window.__PIXI_MCP__ && window.__PIXI_MCP__.version === ${AGENT_VERSION})
    ? window.__PIXI_MCP__.api[${methodJson}](${argsJson})
    : { __needsAgent: true }`

  let result = await evaluate<T & { __needsAgent?: boolean }>(guarded)
  if (result && (result as { __needsAgent?: boolean }).__needsAgent) {
    agentReady = false
    await ensureAgent()
    result = await evaluate<T & { __needsAgent?: boolean }>(
      `window.__PIXI_MCP__.api[${methodJson}](${argsJson})`,
    )
  }
  return result as T
}

export async function screenshotBase64(scale = 1): Promise<string> {
  if (!client) await connect()
  const c = client as CDP.Client
  if (scale > 1) {
    await c.Emulation.setDeviceMetricsOverride({
      width: 0,
      height: 0,
      deviceScaleFactor: scale,
      mobile: false,
    })
    await new Promise((r) => setTimeout(r, 200))
  }
  const { data } = await c.Page.captureScreenshot({ format: 'png' })
  if (scale > 1) {
    await c.Emulation.clearDeviceMetricsOverride()
  }
  return data
}

export async function isConnected(): Promise<boolean> {
  try {
    await evaluate<number>('1+1')
    return true
  } catch {
    return false
  }
}

const KEY_CODES: Record<
  string,
  { code: string; key: string; windowsVirtualKeyCode: number }
> = {
  Enter: { code: 'Enter', key: 'Enter', windowsVirtualKeyCode: 13 },
  Space: { code: 'Space', key: ' ', windowsVirtualKeyCode: 32 },
  Escape: { code: 'Escape', key: 'Escape', windowsVirtualKeyCode: 27 },
  ArrowLeft: { code: 'ArrowLeft', key: 'ArrowLeft', windowsVirtualKeyCode: 37 },
  ArrowRight: { code: 'ArrowRight', key: 'ArrowRight', windowsVirtualKeyCode: 39 },
  ArrowUp: { code: 'ArrowUp', key: 'ArrowUp', windowsVirtualKeyCode: 38 },
  ArrowDown: { code: 'ArrowDown', key: 'ArrowDown', windowsVirtualKeyCode: 40 },
}

function keyInfo(code: string) {
  if (KEY_CODES[code]) return KEY_CODES[code]
  // Single letters / digits -> derive a sensible KeyX / DigitX code.
  if (/^[a-zA-Z]$/.test(code)) {
    const upper = code.toUpperCase()
    return {
      code: `Key${upper}`,
      key: code,
      windowsVirtualKeyCode: upper.charCodeAt(0),
    }
  }
  if (/^[0-9]$/.test(code)) {
    return {
      code: `Digit${code}`,
      key: code,
      windowsVirtualKeyCode: code.charCodeAt(0),
    }
  }
  return { code, key: code, windowsVirtualKeyCode: 0 }
}

export async function sendKey(code: string, holdMs = 0): Promise<void> {
  if (!client) await connect()
  const input = (client as CDP.Client).Input
  const info = keyInfo(code)

  await input.dispatchKeyEvent({
    type: 'keyDown',
    code: info.code,
    key: info.key,
    windowsVirtualKeyCode: info.windowsVirtualKeyCode,
  })

  if (holdMs > 0) {
    await new Promise((r) => setTimeout(r, holdMs))
  }

  await input.dispatchKeyEvent({
    type: 'keyUp',
    code: info.code,
    key: info.key,
    windowsVirtualKeyCode: info.windowsVirtualKeyCode,
  })
}

export async function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}
