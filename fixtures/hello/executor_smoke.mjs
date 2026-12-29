// Dev-only smoke test for the generated executor: runs the real command stream from the built
// wasm module through `execute` against a recording canvas context. Not a deliverable.
//   blood build fixtures/hello --target wasm32-unknown-unknown --emit cdylib -o /tmp/hello.wasm
//   node fixtures/hello/executor_smoke.mjs /tmp/hello.wasm
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { execute, CMD_WORDS, ABI_VERSION } from './bootstrap.js'

const bytes = await readFile(process.argv[2] ?? '/tmp/hello.wasm')
const { instance } = await WebAssembly.instantiate(bytes, {})
const e = instance.exports
const alloc = n => { const p = e.blood_alloc(n, 16) >>> 0; assert.ok(p > 0); return p }

const handle = e.open_surface(320, 200, 0)
assert.ok(handle)
const headerPtr = alloc(32 * 4)
assert.equal(e.step_surface(handle, 1_000_000n, 1, 0, 0, 0, headerPtr, 32), 1)
let dv = new DataView(e.memory.buffer)
assert.equal(dv.getUint32(headerPtr, true), ABI_VERSION)
const textBytes = dv.getUint32(headerPtr + 40, true)
assert.ok(textBytes > 0, 'frame has text')
const textPtr = alloc(textBytes)
assert.equal(e.text_base(handle, textPtr, textBytes), textBytes)
const need = Number(e.read_cmds(handle, 0, 0))
assert.ok(need > 0 && need % CMD_WORDS === 0)
const cmdsPtr = alloc(need * 4)
assert.equal(Number(e.read_cmds(handle, cmdsPtr, need)), need)

const calls = []
const ctx = new Proxy({}, {
  get(t, k) {
    if (k === 'createLinearGradient') return () => ({ addColorStop: () => {} })
    if (typeof k === 'string' && t[k] !== undefined) return t[k]
    return (...args) => { calls.push([k, ...args]) }
  },
  set(t, k, v) { t[k] = v; calls.push([`set:${k}`, v]); return true },
})

dv = new DataView(e.memory.buffer)
execute(ctx, dv, cmdsPtr, need / CMD_WORDS, new Uint8Array(e.memory.buffer, textPtr, textBytes))

const ops = calls.map(c => c[0])
const texts = calls.filter(c => c[0] === 'fillText').map(c => c[1])
assert.ok(ops.includes('setTransform'), 'transform emitted')
assert.ok(ops.includes('clearRect'), 'clear emitted')
assert.ok(ops.includes('fill'), 'fill emitted')
assert.ok(ops.includes('set:font'), 'font emitted')
assert.ok(texts.includes('Arm'), `button label painted (saw ${JSON.stringify(texts)})`)
const fonts = calls.filter(c => c[0] === 'set:font').map(c => c[1])
assert.ok(fonts.every(f => f.includes('px') && !f.includes('{s}')), 'font size substituted')
const colors = calls.filter(c => c[0] === 'set:fillStyle').map(c => c[1])
assert.ok(colors.every(c => typeof c !== 'string' || c.startsWith('rgba(') || c === 'transparent'), 'colors formatted')
// An input frame: click the text field, then re-execute the new command stream.
const nctrlWant = new DataView(e.memory.buffer).getUint32(headerPtr + 44, true)
const controlsPtr = alloc(Math.max(nctrlWant, 1) * 64)
const nctrl = e.read_surface_controls(handle, controlsPtr, nctrlWant)
let field = null
for (let i = 0; i < nctrl; i++) {
  const p = controlsPtr + i * 64
  if (e.memory.buffer.byteLength && new DataView(e.memory.buffer).getUint8(p + 56) === 8) {
    const x = new DataView(e.memory.buffer).getFloat32(p + 16, true)
    const y = new DataView(e.memory.buffer).getFloat32(p + 20, true)
    const w = new DataView(e.memory.buffer).getFloat32(p + 24, true)
    const h = new DataView(e.memory.buffer).getFloat32(p + 28, true)
    field = { x, y, w, h, cx: x + w / 2, cy: y + h / 2 }
  }
}
assert.ok(field, 'field control found')
const { cx: fieldX, cy: fieldY } = field
assert.equal(e.step_surface(handle, 2_000_000n, 4, 0, Math.round(fieldX * 16), Math.round(fieldY * 16), headerPtr, 32), 1, 'pointer down accepted')
assert.equal(e.step_surface(handle, 3_000_000n, 5, 0, Math.round(fieldX * 16), Math.round(fieldY * 16), headerPtr, 32), 1, 'pointer up accepted')
dv = new DataView(e.memory.buffer)
const inputWords = Number(e.read_cmds(handle, 0, 0))
const inputPtr = alloc(inputWords * 4)
assert.equal(Number(e.read_cmds(handle, inputPtr, inputWords)), inputWords)
const inputCalls = []
const inputCtx = new Proxy({}, {
  get(t, k) {
    if (k === 'createLinearGradient') return () => ({ addColorStop: () => {} })
    if (typeof k === 'string' && t[k] !== undefined) return t[k]
    return (...args) => { inputCalls.push([k, ...args]) }
  },
  set(t, k, v) { t[k] = v; inputCalls.push([`set:${k}`, v]); return true },
})
execute(inputCtx, new DataView(e.memory.buffer), inputPtr, inputWords / CMD_WORDS, new Uint8Array(e.memory.buffer, textPtr, textBytes))
assert.ok(inputCalls.some(c => c[0] === 'set:font'), 'input frame still paints text')

// A typed character: EV_TEXT (kind 8) with b = scalar, then the frame must repaint it.
assert.equal(e.step_surface(handle, 4_000_000n, 8, 0, 0, 90 /* Z */, headerPtr, 32), 1, 'EV_TEXT accepted')
dv = new DataView(e.memory.buffer)
const typedBytes = dv.getUint32(headerPtr + 40, true)
const typedTextPtr = alloc(Math.max(typedBytes, 1))
assert.equal(e.text_base(handle, typedTextPtr, typedBytes), typedBytes)
const typedText = new TextDecoder().decode(new Uint8Array(e.memory.buffer, typedTextPtr, typedBytes))
assert.ok(typedText.includes('Z'), `typed character reached the text plane (saw ${JSON.stringify(typedText)})`)
const typedWords = Number(e.read_cmds(handle, 0, 0))
const typedPtr = alloc(typedWords * 4)
assert.equal(Number(e.read_cmds(handle, typedPtr, typedWords)), typedWords)
const typedCalls = []
const typedCtx = new Proxy({}, {
  get(t, k) {
    if (k === 'createLinearGradient') return () => ({ addColorStop: () => {} })
    if (typeof k === 'string' && t[k] !== undefined) return t[k]
    return (...args) => { typedCalls.push([k, ...args]) }
  },
  set(t, k, v) { t[k] = v; typedCalls.push([`set:${k}`, v]); return true },
})
execute(typedCtx, new DataView(e.memory.buffer), typedPtr, typedWords / CMD_WORDS, new Uint8Array(e.memory.buffer, typedTextPtr, typedBytes))
const typedTexts = typedCalls.filter(c => c[0] === 'fillText')
assert.ok(typedTexts.some(c => String(c[1]).includes('Z')), 'typed value is painted, not only in the text plane')
// The field's own run, not the app's bound status label at the top of the panel.
assert.ok(typedTexts.some(c => String(c[1]).includes('Z')
  && c[2] >= field.x - 1 && c[2] <= field.x + field.w + 1
  && c[3] >= field.y - 1 && c[3] <= field.y + field.h + 1), 'typed value is painted inside the field strip')

assert.equal(e.close_surface(handle), 1)
console.log(`executor ok: ${need / CMD_WORDS} commands, ${texts.length} text runs, ${colors.length} fill styles, label ${JSON.stringify(texts[0])}`)
