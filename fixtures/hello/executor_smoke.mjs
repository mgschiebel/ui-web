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
execute(ctx, dv, cmdsPtr, need, new Uint8Array(e.memory.buffer, textPtr, textBytes))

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
assert.equal(e.close_surface(handle), 1)
console.log(`executor ok: ${need / CMD_WORDS} commands, ${texts.length} text runs, ${colors.length} fill styles, label ${JSON.stringify(texts[0])}`)
