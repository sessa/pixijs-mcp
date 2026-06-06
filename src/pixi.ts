/**
 * Page-side JavaScript injected via the Chrome DevTools Protocol to introspect
 * and control a running PixiJS application. These are strings evaluated inside
 * the page, not imported modules.
 *
 * Discovery order for the PixiJS Application:
 *   1. A custom expression from PIXI_APP_EXPR (if set)
 *   2. globalThis.__PIXI_APP__                       (common convention)
 *   3. globalThis.__PIXI_DEVTOOLS__.app              (PixiJS devtools)
 *   4. globalThis.__PIXI_STAGE__ / __PIXI_RENDERER__ (partial, stage/renderer only)
 *
 * To make any PixiJS app discoverable, add one of:
 *   globalThis.__PIXI_APP__ = app;
 *   globalThis.__PIXI_DEVTOOLS__ = { app };
 */

function appExpr(): string {
  const custom = process.env.PIXI_APP_EXPR
  return custom && custom.trim().length > 0 ? `(${custom})` : 'null'
}

/**
 * Defines helper functions in the page scope. Every builder below wraps its
 * body so these helpers are available. Returns a string of `const ... ;`
 * declarations (no trailing return).
 */
function helpers(): string {
  return `
  const __custom = ${appExpr()};
  const __resolveApp = () => {
    const g = globalThis;
    if (__custom) return __custom;
    if (g.__PIXI_APP__) return g.__PIXI_APP__;
    if (g.__PIXI_DEVTOOLS__ && g.__PIXI_DEVTOOLS__.app) return g.__PIXI_DEVTOOLS__.app;
    const dt = g.__PIXI_DEVTOOLS__ || {};
    const stage = g.__PIXI_STAGE__ || dt.stage || null;
    const renderer = g.__PIXI_RENDERER__ || dt.renderer || null;
    if (stage || renderer) return { stage, renderer, ticker: g.__PIXI_TICKER__ || (renderer && renderer.runners ? null : null), __partial: true };
    return null;
  };
  const __nodeType = (n) => (n && n.constructor && n.constructor.name) || 'Unknown';
  const __num = (v) => (typeof v === 'number' && isFinite(v) ? v : null);
  const __safeDim = (fn) => { try { const v = fn(); return __num(v); } catch (e) { return null; } };
  const __getStage = (app) => (app && app.stage) ? app.stage : null;
  const __resolveNode = (path) => {
    const app = __resolveApp();
    if (!app) return null;
    let node = __getStage(app);
    if (!node) return null;
    if (path == null || path === '' || path === '/') return node;
    const parts = String(path).split('/').filter(Boolean);
    for (const p of parts) {
      const idx = parseInt(p, 10);
      if (!node.children || !node.children[idx]) return null;
      node = node.children[idx];
    }
    return node;
  };
  const __serializeNode = (n, depth, path) => {
    const o = {
      path: path,
      label: (n.label != null ? n.label : (n.name != null ? n.name : null)),
      type: __nodeType(n),
      visible: n.visible,
      renderable: n.renderable,
      alpha: __num(n.alpha),
      x: __num(n.x),
      y: __num(n.y),
      scale: n.scale ? { x: __num(n.scale.x), y: __num(n.scale.y) } : null,
      pivot: n.pivot ? { x: __num(n.pivot.x), y: __num(n.pivot.y) } : null,
      rotation: __num(n.rotation),
      zIndex: __num(n.zIndex),
      width: __safeDim(() => n.width),
      height: __safeDim(() => n.height),
      tint: (n.tint != null ? n.tint : null),
      childCount: n.children ? n.children.length : 0,
    };
    if (depth > 0 && n.children && n.children.length) {
      o.children = n.children.map((c, i) =>
        __serializeNode(c, depth - 1, path === '' ? String(i) : path + '/' + i),
      );
    }
    return o;
  };
  `
}

function wrap(body: string): string {
  return `(() => {
  ${helpers()}
  ${body}
})()`
}

export const JS_CHECK_CONNECTION = wrap(`
  const app = __resolveApp();
  const PIXI = globalThis.PIXI || null;
  return {
    connected: true,
    pixiAppFound: !!app,
    partial: !!(app && app.__partial),
    pixiVersion: (PIXI && PIXI.VERSION) || (globalThis.__PIXI_DEVTOOLS__ && globalThis.__PIXI_DEVTOOLS__.pixi && globalThis.__PIXI_DEVTOOLS__.pixi.VERSION) || null,
    hasStage: !!(app && app.stage),
    hasRenderer: !!(app && app.renderer),
    hasTicker: !!(app && app.ticker),
    hint: app ? undefined : 'No PixiJS app found. Expose it via globalThis.__PIXI_APP__ = app; or set PIXI_APP_EXPR.',
  };
`)

export const JS_GET_APP_INFO = wrap(`
  const app = __resolveApp();
  if (!app) return { error: 'No PixiJS app found. Set globalThis.__PIXI_APP__ or PIXI_APP_EXPR.' };
  const r = app.renderer || null;
  const t = app.ticker || null;
  const screen = (r && r.screen) || app.screen || null;
  return {
    partial: !!app.__partial,
    renderer: r ? {
      type: __nodeType(r),
      width: __num(r.width),
      height: __num(r.height),
      resolution: __num(r.resolution),
    } : null,
    screen: screen ? { width: __num(screen.width), height: __num(screen.height) } : null,
    ticker: t ? {
      FPS: __num(t.FPS),
      minFPS: __num(t.minFPS),
      maxFPS: __num(t.maxFPS),
      deltaMS: __num(t.deltaMS),
      speed: __num(t.speed),
      started: !!t.started,
      count: __num(t.count),
    } : null,
    stage: app.stage ? {
      type: __nodeType(app.stage),
      childCount: app.stage.children ? app.stage.children.length : 0,
    } : null,
  };
`)

export const JS_GET_TICKER = wrap(`
  const app = __resolveApp();
  if (!app || !app.ticker) return { error: 'No ticker available on the PixiJS app.' };
  const t = app.ticker;
  return {
    FPS: __num(t.FPS),
    minFPS: __num(t.minFPS),
    maxFPS: __num(t.maxFPS),
    deltaMS: __num(t.deltaMS),
    deltaTime: __num(t.deltaTime),
    speed: __num(t.speed),
    started: !!t.started,
    count: __num(t.count),
    lastTime: __num(t.lastTime),
  };
`)

export const JS_COUNT_NODES = wrap(`
  const app = __resolveApp();
  const stage = __getStage(app);
  if (!stage) return { error: 'No stage available.' };
  const counts = {};
  let total = 0;
  const walk = (n) => {
    total++;
    const tp = __nodeType(n);
    counts[tp] = (counts[tp] || 0) + 1;
    if (n.children) n.children.forEach(walk);
  };
  walk(stage);
  return { total: total, byType: counts };
`)

export function jsGetSceneTree(path: string | undefined, depth: number): string {
  const pathLiteral = JSON.stringify(path ?? '')
  return wrap(`
  const node = __resolveNode(${pathLiteral});
  if (!node) return { error: 'No node found at path ${'$'}{${pathLiteral}} (or no PixiJS app).' };
  return __serializeNode(node, ${depth}, ${pathLiteral} === '' ? '' : ${pathLiteral});
`)
}

export function jsGetNode(path: string): string {
  const pathLiteral = JSON.stringify(path)
  return wrap(`
  const n = __resolveNode(${pathLiteral});
  if (!n) return { error: 'No node found at path ' + ${pathLiteral} };
  let bounds = null;
  try {
    if (typeof n.getBounds === 'function') {
      const b = n.getBounds();
      bounds = { x: __num(b.x), y: __num(b.y), width: __num(b.width), height: __num(b.height) };
    }
  } catch (e) {}
  const base = __serializeNode(n, 0, ${pathLiteral});
  base.angle = __num(n.angle);
  base.skew = n.skew ? { x: __num(n.skew.x), y: __num(n.skew.y) } : null;
  base.worldAlpha = __num(n.worldAlpha);
  base.bounds = bounds;
  base.texture = (n.texture && n.texture.label != null) ? n.texture.label : (n.texture ? 'Texture' : null);
  base.text = (typeof n.text === 'string') ? n.text : null;
  base.children = n.children ? n.children.map((c, i) => ({
    index: i,
    path: ${pathLiteral} === '' ? String(i) : ${pathLiteral} + '/' + i,
    label: (c.label != null ? c.label : (c.name != null ? c.name : null)),
    type: __nodeType(c),
  })) : [];
  return base;
`)
}

export function jsFindNodes(query: string | undefined, type: string | undefined, limit: number): string {
  const q = (query ?? '').toLowerCase()
  const qLiteral = JSON.stringify(q)
  const typeLiteral = JSON.stringify((type ?? '').toLowerCase())
  return wrap(`
  const app = __resolveApp();
  const stage = __getStage(app);
  if (!stage) return { error: 'No stage available.' };
  const q = ${qLiteral};
  const typeFilter = ${typeLiteral};
  const out = [];
  const walk = (n, path) => {
    if (out.length >= ${limit}) return;
    const label = (n.label != null ? n.label : (n.name != null ? n.name : '')) || '';
    const tp = __nodeType(n);
    const labelMatch = q === '' || String(label).toLowerCase().includes(q);
    const typeMatch = typeFilter === '' || tp.toLowerCase().includes(typeFilter);
    if (labelMatch && typeMatch && path !== '') out.push({ path: path, label: label || null, type: tp });
    if (n.children) n.children.forEach((c, i) => walk(c, path === '' ? String(i) : path + '/' + i));
  };
  walk(stage, '');
  return { count: out.length, matches: out };
`)
}

const SETTABLE = new Set(['x', 'y', 'alpha', 'rotation', 'angle', 'visible', 'renderable', 'zIndex', 'tint', 'scaleX', 'scaleY'])

export function jsSetNodeProperty(path: string, property: string, value: number | boolean): string {
  const pathLiteral = JSON.stringify(path)
  const propLiteral = JSON.stringify(property)
  const valueLiteral = JSON.stringify(value)
  return wrap(`
  const allowed = ${JSON.stringify([...SETTABLE])};
  const prop = ${propLiteral};
  if (!allowed.includes(prop)) return { error: 'Property "' + prop + '" is not settable. Allowed: ' + allowed.join(', ') };
  const n = __resolveNode(${pathLiteral});
  if (!n) return { error: 'No node found at path ' + ${pathLiteral} };
  const v = ${valueLiteral};
  if (prop === 'scaleX') { n.scale.x = v; }
  else if (prop === 'scaleY') { n.scale.y = v; }
  else { n[prop] = v; }
  return { ok: true, path: ${pathLiteral}, property: prop, value: v };
`)
}

export function jsTickerControl(action: 'start' | 'stop' | 'update'): string {
  return wrap(`
  const app = __resolveApp();
  if (!app || !app.ticker) return { error: 'No ticker available.' };
  const t = app.ticker;
  ${
    action === 'start'
      ? 't.start();'
      : action === 'stop'
        ? 't.stop();'
        : 'if (typeof t.update === "function") t.update(performance.now());'
  }
  return { ok: true, action: '${action}', started: !!t.started, FPS: __num(t.FPS) };
`)
}

export function jsSetTickerSpeed(speed: number): string {
  return wrap(`
  const app = __resolveApp();
  if (!app || !app.ticker) return { error: 'No ticker available.' };
  app.ticker.speed = ${speed};
  return { ok: true, speed: __num(app.ticker.speed) };
`)
}
