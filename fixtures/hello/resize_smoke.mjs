// Dev-only smoke for the generated bootstrap's live-resize path and reused command buffer:
// a wide frame paints the breakpoint rows, then a ResizeObserver shrink must re-lay out and must
// not replay the previous frame's command tail. Not a deliverable.
//   blood build fixtures/hello --target wasm32-unknown-unknown --emit cdylib -o /tmp/hello.wasm
//   node fixtures/hello/resize_smoke.mjs /tmp/hello.wasm
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { start } from './bootstrap.js'

const bytes = await readFile(process.argv[2] ?? '/tmp/opencode/hello.wasm')
const calls = []
const ctx = new Proxy({}, {
  get(t, k) {
    if (k === 'createLinearGradient') return () => ({ addColorStop: () => {} })
    if (typeof k === 'string' && t[k] !== undefined) return t[k]
    return (...args) => { calls.push([k, ...args]) }
  },
  set(t, k, v) { t[k] = v; calls.push([`set:${k}`, v]); return true },
})

const canvas = {
  clientWidth: 900, clientHeight: 600, width: 0, height: 0,
  getContext: () => ctx,
  addEventListener() {},
  focus() {},
  setPointerCapture() {},
  releasePointerCapture() {},
}
let observe = null
globalThis.ResizeObserver = class {
  constructor(cb) { observe = cb }
  observe() {}
}

const app = await start({ wasm: bytes.buffer, canvas, net: false })
const texts = () => calls.filter(c => c[0] === 'fillText').map(c => c[1])
const fills = () => calls.filter(c => c[0] === 'set:fillStyle').map(c => c[1])
const first = texts()
assert.ok(first.includes('Row gamma'), `wide frame paints the breakpoint rows (saw ${JSON.stringify(first)})`)
assert.ok(fills().includes('rgba(255,0,255,1)'), 'wide frame paints the marker quad')
assert.equal(canvas.width, 900)

// Shrink across the breakpoint through the real observer path (set_viewport + EV_RESIZE).
calls.length = 0
canvas.clientWidth = 390
canvas.clientHeight = 844
observe()
const second = texts()
assert.equal(canvas.width, 390, 'backing store follows the CSS size')
assert.ok(second.includes('Theme'), 'narrow frame still paints')
// The stale tail replays old CMD_TEXT offsets against the new text plane, so it shows up as
// empty fillText runs rather than the old labels. The narrow tree has exactly four runs.
assert.equal(second.length, 4, `stale wide commands must not replay (saw ${JSON.stringify(second)})`)
assert.ok(!second.includes('Row gamma') && !second.includes('Row alpha'), 'no old labels')
assert.ok(!fills().includes('rgba(255,0,255,1)'), 'no stale marker quad from the wide tree')
app.stop()
console.log(`resize ok: wide ${first.length} runs -> narrow ${second.length} runs`)
