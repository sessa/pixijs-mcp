/**
 * Page-side agent for introspecting and controlling a running PixiJS app.
 *
 * `pixiAgentMain` is authored as a normal function so it gets full editor
 * tooling (syntax highlighting, type-checking, linting). It is serialized with
 * `Function.prototype.toString()` and injected into the page exactly once to
 * install `window.__PIXI_MCP__`. Tool calls then invoke a named method on
 * `window.__PIXI_MCP__.api`, passing arguments as JSON data — so request data
 * is never interpolated into code (no escaping/injection pitfalls).
 *
 * Constraints (because the function is serialized, not closed over):
 *   - It must be fully self-contained: no references to module-scope variables,
 *     imports, or `this`. All configuration arrives via the single argument.
 *
 * Discovery order for the PixiJS Application:
 *   1. A custom expression from PIXI_APP_EXPR (if set)
 *   2. globalThis.__PIXI_APP__                       (common convention)
 *   3. globalThis.__PIXI_DEVTOOLS__.app              (PixiJS devtools)
 *   4. globalThis.__PIXI_STAGE__ / __PIXI_RENDERER__ (partial, stage/renderer only)
 */

export const AGENT_VERSION = 2

export interface AgentConfig {
  version: number
  /** Operator-provided expression returning the PixiJS Application, or null. */
  appExpr: string | null
}

/* eslint-disable @typescript-eslint/no-explicit-any */
function pixiAgentMain(config: AgentConfig): number {
  const g: any = globalThis

  const SETTABLE = ['x', 'y', 'alpha', 'rotation', 'angle', 'visible', 'renderable', 'zIndex', 'tint', 'scaleX', 'scaleY']

  const num = (v: any): number | null => (typeof v === 'number' && isFinite(v) ? v : null)
  const safeDim = (fn: () => any): number | null => {
    try {
      return num(fn())
    } catch {
      return null
    }
  }
  const nodeType = (n: any): string => (n && n.constructor && n.constructor.name) || 'Unknown'

  const resolveApp = (): any => {
    if (config.appExpr) {
      try {
        // Operator-provided config expression (e.g. "window.myGame.app").
        // eslint-disable-next-line no-new-func
        const v = new Function('return (' + config.appExpr + ')')()
        if (v) return v
      } catch {
        /* fall through to globals */
      }
    }
    if (g.__PIXI_APP__) return g.__PIXI_APP__
    const dt = g.__PIXI_DEVTOOLS__ || {}
    if (dt.app) return dt.app
    const stage = g.__PIXI_STAGE__ || dt.stage || null
    const renderer = g.__PIXI_RENDERER__ || dt.renderer || null
    if (stage || renderer) return { stage, renderer, ticker: g.__PIXI_TICKER__ || null, __partial: true }
    return null
  }

  const getStage = (app: any): any => (app && app.stage ? app.stage : null)

  const childPath = (parent: string, i: number): string => (parent === '' ? String(i) : parent + '/' + i)

  const resolveNode = (path: string | null | undefined): any => {
    const app = resolveApp()
    if (!app) return null
    let node = getStage(app)
    if (!node) return null
    if (path == null || path === '' || path === '/') return node
    const parts = String(path).split('/').filter(Boolean)
    for (const p of parts) {
      const idx = parseInt(p, 10)
      if (!node.children || !node.children[idx]) return null
      node = node.children[idx]
    }
    return node
  }

  const serializeNode = (n: any, depth: number, path: string): any => {
    const o: any = {
      path,
      label: n.label != null ? n.label : n.name != null ? n.name : null,
      type: nodeType(n),
      visible: n.visible,
      renderable: n.renderable,
      alpha: num(n.alpha),
      x: num(n.x),
      y: num(n.y),
      scale: n.scale ? { x: num(n.scale.x), y: num(n.scale.y) } : null,
      pivot: n.pivot ? { x: num(n.pivot.x), y: num(n.pivot.y) } : null,
      rotation: num(n.rotation),
      zIndex: num(n.zIndex),
      width: safeDim(() => n.width),
      height: safeDim(() => n.height),
      tint: n.tint != null ? n.tint : null,
      childCount: n.children ? n.children.length : 0,
    }
    if (depth > 0 && n.children && n.children.length) {
      o.children = n.children.map((c: any, i: number) => serializeNode(c, depth - 1, childPath(path, i)))
    }
    return o
  }

  const api = {
    checkConnection() {
      const app = resolveApp()
      const PIXI = g.PIXI || null
      const dt = g.__PIXI_DEVTOOLS__ || {}
      return {
        connected: true,
        pixiAppFound: !!app,
        partial: !!(app && app.__partial),
        pixiVersion: (PIXI && PIXI.VERSION) || (dt.pixi && dt.pixi.VERSION) || null,
        hasStage: !!(app && app.stage),
        hasRenderer: !!(app && app.renderer),
        hasTicker: !!(app && app.ticker),
        hint: app ? undefined : 'No PixiJS app found. Expose it via globalThis.__PIXI_APP__ = app; or set PIXI_APP_EXPR.',
      }
    },

    getAppInfo() {
      const app = resolveApp()
      if (!app) return { error: 'No PixiJS app found. Set globalThis.__PIXI_APP__ or PIXI_APP_EXPR.' }
      const r = app.renderer || null
      const t = app.ticker || null
      const screen = (r && r.screen) || app.screen || null
      return {
        partial: !!app.__partial,
        renderer: r
          ? { type: nodeType(r), width: num(r.width), height: num(r.height), resolution: num(r.resolution) }
          : null,
        screen: screen ? { width: num(screen.width), height: num(screen.height) } : null,
        ticker: t
          ? {
              FPS: num(t.FPS),
              minFPS: num(t.minFPS),
              maxFPS: num(t.maxFPS),
              deltaMS: num(t.deltaMS),
              speed: num(t.speed),
              started: !!t.started,
              count: num(t.count),
            }
          : null,
        stage: app.stage
          ? { type: nodeType(app.stage), childCount: app.stage.children ? app.stage.children.length : 0 }
          : null,
      }
    },

    getTicker() {
      const app = resolveApp()
      if (!app || !app.ticker) return { error: 'No ticker available on the PixiJS app.' }
      const t = app.ticker
      return {
        FPS: num(t.FPS),
        minFPS: num(t.minFPS),
        maxFPS: num(t.maxFPS),
        deltaMS: num(t.deltaMS),
        deltaTime: num(t.deltaTime),
        speed: num(t.speed),
        started: !!t.started,
        count: num(t.count),
        lastTime: num(t.lastTime),
      }
    },

    countNodes() {
      const app = resolveApp()
      const stage = getStage(app)
      if (!stage) return { error: 'No stage available.' }
      const counts: Record<string, number> = {}
      let total = 0
      const walk = (n: any) => {
        total++
        const tp = nodeType(n)
        counts[tp] = (counts[tp] || 0) + 1
        if (n.children) n.children.forEach(walk)
      }
      walk(stage)
      return { total, byType: counts }
    },

    getSceneTree(args: { path?: string; depth?: number }) {
      const path = args.path ?? ''
      const depth = args.depth ?? 3
      const node = resolveNode(path)
      if (!node) return { error: 'No node found at path "' + path + '" (or no PixiJS app).' }
      return serializeNode(node, depth, path)
    },

    getNode(args: { path: string }) {
      const path = args.path
      const n = resolveNode(path)
      if (!n) return { error: 'No node found at path "' + path + '"' }
      let bounds: any = null
      try {
        if (typeof n.getBounds === 'function') {
          const b = n.getBounds()
          bounds = { x: num(b.x), y: num(b.y), width: num(b.width), height: num(b.height) }
        }
      } catch {
        /* getBounds can throw on detached nodes */
      }
      const base = serializeNode(n, 0, path)
      base.angle = num(n.angle)
      base.skew = n.skew ? { x: num(n.skew.x), y: num(n.skew.y) } : null
      base.worldAlpha = num(n.worldAlpha)
      base.bounds = bounds
      base.texture = n.texture && n.texture.label != null ? n.texture.label : n.texture ? 'Texture' : null
      base.text = typeof n.text === 'string' ? n.text : null
      base.children = n.children
        ? n.children.map((c: any, i: number) => ({
            index: i,
            path: childPath(path, i),
            label: c.label != null ? c.label : c.name != null ? c.name : null,
            type: nodeType(c),
          }))
        : []
      return base
    },

    findNodes(args: { query?: string; type?: string; limit?: number }) {
      const app = resolveApp()
      const stage = getStage(app)
      if (!stage) return { error: 'No stage available.' }
      const q = (args.query ?? '').toLowerCase()
      const typeFilter = (args.type ?? '').toLowerCase()
      const limit = args.limit ?? 50
      const out: any[] = []
      const walk = (n: any, path: string) => {
        if (out.length >= limit) return
        const label = (n.label != null ? n.label : n.name != null ? n.name : '') || ''
        const tp = nodeType(n)
        const labelMatch = q === '' || String(label).toLowerCase().includes(q)
        const typeMatch = typeFilter === '' || tp.toLowerCase().includes(typeFilter)
        if (labelMatch && typeMatch && path !== '') out.push({ path, label: label || null, type: tp })
        if (n.children) n.children.forEach((c: any, i: number) => walk(c, childPath(path, i)))
      }
      walk(stage, '')
      return { count: out.length, matches: out }
    },

    setNodeProperty(args: { path: string; property: string; value: number | boolean }) {
      const prop = args.property
      if (SETTABLE.indexOf(prop) === -1) {
        return { error: 'Property "' + prop + '" is not settable. Allowed: ' + SETTABLE.join(', ') }
      }
      const n = resolveNode(args.path)
      if (!n) return { error: 'No node found at path "' + args.path + '"' }
      const v = args.value
      if (prop === 'scaleX') n.scale.x = v
      else if (prop === 'scaleY') n.scale.y = v
      else (n as any)[prop] = v
      return { ok: true, path: args.path, property: prop, value: v }
    },

    tickerControl(args: { action: 'start' | 'stop' | 'update' }) {
      const app = resolveApp()
      if (!app || !app.ticker) return { error: 'No ticker available.' }
      const t = app.ticker
      if (args.action === 'start') t.start()
      else if (args.action === 'stop') t.stop()
      else if (typeof t.update === 'function') t.update(performance.now())
      return { ok: true, action: args.action, started: !!t.started, FPS: num(t.FPS) }
    },

    setTickerSpeed(args: { speed: number }) {
      const app = resolveApp()
      if (!app || !app.ticker) return { error: 'No ticker available.' }
      app.ticker.speed = args.speed
      return { ok: true, speed: num(app.ticker.speed) }
    },
  }

  g.__PIXI_MCP__ = { version: config.version, api }
  return config.version
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export type AgentMethod = keyof ReturnType<typeof getApiShape>
// Helper purely for the type above; never called.
function getApiShape() {
  return {
    checkConnection: 0,
    getAppInfo: 0,
    getTicker: 0,
    countNodes: 0,
    getSceneTree: 0,
    getNode: 0,
    findNodes: 0,
    setNodeProperty: 0,
    tickerControl: 0,
    setTickerSpeed: 0,
  }
}

/**
 * Build the one-time injection snippet that installs `window.__PIXI_MCP__`.
 * The agent function is serialized verbatim; only the operator config object
 * (version + optional PIXI_APP_EXPR) is interpolated, as JSON.
 */
export function buildAgentSource(appExpr: string | undefined): string {
  const config: AgentConfig = { version: AGENT_VERSION, appExpr: appExpr && appExpr.trim() ? appExpr : null }
  return `(${pixiAgentMain.toString()})(${JSON.stringify(config)})`
}
