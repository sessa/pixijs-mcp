#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { evaluate, screenshotBase64, sendKey, isConnected } from './bridge.js'
import {
  JS_CHECK_CONNECTION,
  JS_GET_APP_INFO,
  JS_GET_TICKER,
  JS_COUNT_NODES,
  jsGetSceneTree,
  jsGetNode,
  jsFindNodes,
  jsSetNodeProperty,
  jsTickerControl,
  jsSetTickerSpeed,
} from './pixi.js'

const server = new McpServer({
  name: 'pixijs',
  version: '1.0.0',
})

function json(data: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] }
}

// ---------------------------------------------------------------------------
// Connection & app info
// ---------------------------------------------------------------------------

server.tool(
  'check_connection',
  'Verify the MCP server can reach the page over CDP and whether a PixiJS Application was discovered. Reports the detected PixiJS version and whether stage/renderer/ticker are available. Use this first to diagnose setup.',
  {},
  async () => {
    const reachable = await isConnected()
    if (!reachable) {
      return json({
        connected: false,
        hint: 'Could not evaluate JS in the page. Is Chrome running with --remote-debugging-port=9222 and the app open? Set PIXI_URL to match the tab.',
      })
    }
    return json(await evaluate(JS_CHECK_CONNECTION))
  },
)

server.tool(
  'get_app_info',
  'High-level snapshot of the PixiJS Application: renderer type/size/resolution, screen dimensions, ticker (FPS/min/max/deltaMS/speed/started), and stage child count.',
  {},
  async () => json(await evaluate(JS_GET_APP_INFO)),
)

server.tool(
  'get_ticker',
  'Current ticker stats: FPS, minFPS, maxFPS, deltaMS, deltaTime, speed, started, and listener count. Useful for diagnosing frame-rate and update issues.',
  {},
  async () => json(await evaluate(JS_GET_TICKER)),
)

server.tool(
  'count_nodes',
  'Total number of display objects in the scene graph and a breakdown by type (Sprite, Container, Graphics, Text, etc.). Useful for spotting leaks or unexpectedly large trees.',
  {},
  async () => json(await evaluate(JS_COUNT_NODES)),
)

// ---------------------------------------------------------------------------
// Scene graph inspection
// ---------------------------------------------------------------------------

server.tool(
  'get_scene_tree',
  'Recursively serialize the scene graph as a nested tree. Each node reports path, label, type, transform (x/y/scale/pivot/rotation), alpha, visible, renderable, zIndex, width/height, tint, and childCount. Paths are "/"-joined child indices from the stage (e.g. "0/2/1").',
  {
    path: z
      .string()
      .optional()
      .describe('Node path to start from (e.g. "0/2"). Omit or "" for the stage root.'),
    depth: z
      .number()
      .int()
      .min(0)
      .max(50)
      .optional()
      .describe('How many levels deep to recurse. Default 3.'),
  },
  async ({ path, depth }) => json(await evaluate(jsGetSceneTree(path, depth ?? 3))),
)

server.tool(
  'get_node',
  'Detailed info for a single node by path: full transform, angle, skew, worldAlpha, bounds (getBounds), texture label, text content (if a Text), plus a shallow list of its direct children with their paths.',
  {
    path: z
      .string()
      .describe('Node path, "/"-joined child indices from the stage (e.g. "0/2/1"). "" = stage.'),
  },
  async ({ path }) => json(await evaluate(jsGetNode(path))),
)

server.tool(
  'find_nodes',
  'Search the scene graph for nodes by label substring and/or type substring. Returns matching paths, labels, and types (capped by limit). Great for locating a sprite/container without walking the whole tree.',
  {
    query: z.string().optional().describe('Case-insensitive substring to match against node label/name.'),
    type: z
      .string()
      .optional()
      .describe('Case-insensitive substring to match against node type (e.g. "sprite", "text", "container").'),
    limit: z.number().int().min(1).max(500).optional().describe('Max matches to return. Default 50.'),
  },
  async ({ query, type, limit }) => json(await evaluate(jsFindNodes(query, type, limit ?? 50))),
)

// ---------------------------------------------------------------------------
// Visuals & raw access
// ---------------------------------------------------------------------------

server.tool(
  'get_screenshot',
  'Capture a PNG screenshot of the page (the rendered PixiJS canvas and surrounding DOM) and return it as an image.',
  {
    scale: z.number().min(1).max(4).optional().describe('Device scale factor for higher-resolution capture. Default 1.'),
  },
  async ({ scale }) => {
    const data = await screenshotBase64(scale ?? 1)
    return { content: [{ type: 'image' as const, data, mimeType: 'image/png' }] }
  },
)

server.tool(
  'eval',
  'Evaluate an arbitrary JavaScript expression in the page and return the JSON-serializable result. Escape hatch for anything the typed tools do not cover (e.g. "window.__PIXI_APP__.stage.children.length"). Awaits promises.',
  {
    expression: z.string().describe('A JavaScript expression to evaluate in the page context.'),
  },
  async ({ expression }) => {
    const result = await evaluate(`(() => { return (${expression}); })()`)
    return json(result)
  },
)

server.tool(
  'send_key',
  'Dispatch a keyboard key press to the page (keyDown + keyUp). Accepts named keys (Enter, Space, Escape, ArrowLeft/Right/Up/Down) or single letters/digits. Optionally hold the key for a duration.',
  {
    key: z.string().describe('Key to press: Enter, Space, Escape, ArrowLeft/Right/Up/Down, or a single letter/digit.'),
    holdMs: z.number().int().min(0).max(10000).optional().describe('Milliseconds to hold the key down. Default 0.'),
  },
  async ({ key, holdMs }) => {
    await sendKey(key, holdMs ?? 0)
    return json({ ok: true, key, holdMs: holdMs ?? 0 })
  },
)

// ---------------------------------------------------------------------------
// Mutation & control
// ---------------------------------------------------------------------------

server.tool(
  'set_node_property',
  'Set a single property on a node by path. Allowed: x, y, alpha, rotation, angle, visible, renderable, zIndex, tint, scaleX, scaleY. Useful for poking at layout/visibility while debugging.',
  {
    path: z.string().describe('Node path, "/"-joined child indices from the stage.'),
    property: z
      .enum(['x', 'y', 'alpha', 'rotation', 'angle', 'visible', 'renderable', 'zIndex', 'tint', 'scaleX', 'scaleY'])
      .describe('Property to set.'),
    value: z.union([z.number(), z.boolean()]).describe('New value (number, or boolean for visible/renderable).'),
  },
  async ({ path, property, value }) => json(await evaluate(jsSetNodeProperty(path, property, value))),
)

server.tool(
  'control_ticker',
  'Control the render loop: "stop" pauses the ticker, "start" resumes it, "update" advances a single frame manually (useful while stopped). Returns the resulting started/FPS state.',
  {
    action: z.enum(['start', 'stop', 'update']).describe('start = resume, stop = pause, update = step one frame.'),
  },
  async ({ action }) => json(await evaluate(jsTickerControl(action))),
)

server.tool(
  'set_ticker_speed',
  'Set the ticker speed multiplier (1 = normal, 0.5 = half speed / slow-mo, 2 = double). Useful for inspecting fast animations in slow motion.',
  {
    speed: z.number().min(0).max(10).describe('Speed multiplier applied to deltaTime.'),
  },
  async ({ speed }) => json(await evaluate(jsSetTickerSpeed(speed))),
)

async function main() {
  const transport = new StdioServerTransport()
  await server.connect(transport)
  // eslint-disable-next-line no-console
  console.error('PixiJS MCP server running on stdio')
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error('Fatal error:', err)
  process.exit(1)
})
