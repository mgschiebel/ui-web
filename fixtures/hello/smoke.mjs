// Dev-only smoke test for the hello fixture: open -> step -> read_cmds -> text_base -> close.
// Not part of the pure-Blood deliverable: run it with
//   blood build fixtures/hello --target wasm32-unknown-unknown --emit cdylib -o /tmp/hello.wasm
//   node fixtures/hello/smoke.mjs /tmp/hello.wasm
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'

const bytes = await readFile(process.argv[2] ?? '/tmp/opencode/hello.wasm')
const { module, instance } = await WebAssembly.instantiate(bytes, {})
assert.equal(WebAssembly.Module.imports(module).length, 0, 'module must be import-free')
const e = instance.exports
const HEADER_WORDS = 32
const CMD_WORDS = 12
const STRIDE = { quad: 80, clip: 32, control: 64, stroke: 64, run: 64 }

const view = n => new DataView(e.memory.buffer)
function alloc(n) {
  const p = e.blood_alloc(n, 16) >>> 0
  assert.ok(p > 0, `alloc ${n}`)
  return p
}

assert.equal(typeof e.open_surface, 'function')
const handle = e.open_surface(400, 300, 0)
assert.ok(handle, 'open_surface returned a handle')

const headerPtr = alloc(HEADER_WORDS * 4)
assert.equal(e.step_surface(handle, 1_000_000n, 1, 0, 0, 0, headerPtr, HEADER_WORDS), 1, 'step ok')
let dv = view()
assert.equal(dv.getUint32(headerPtr, true), 2, 'ABI v2')
const quads = dv.getUint32(headerPtr + 8, true)
const textBytes = dv.getUint32(headerPtr + 40, true)
const controls = dv.getUint32(headerPtr + 44, true)
assert.ok(quads > 0, 'frame has quads')

// read_cmds: ask for the length, then pull the words into caller memory.
const zero = alloc(4)
const need = Number(e.read_cmds(handle, zero, 0))
assert.ok(need > 0 && need % CMD_WORDS === 0, `command words ${need}`)
const cmdsPtr = alloc(need * 4)
assert.equal(Number(e.read_cmds(handle, cmdsPtr, need)), need, 'read_cmds copies')
dv = view()
assert.equal(dv.getUint32(cmdsPtr, true), 0, 'first command is SET_TRANSFORM')
assert.equal(dv.getUint32(cmdsPtr + CMD_WORDS * 4, true), 1, 'second command is CLEAR')

// A plane copy reports the header count, in caller-allocated memory.
const quadPtr = alloc(quads * STRIDE.quad)
assert.equal(e.read_surface_quads(handle, quadPtr, quads), quads, 'read_surface_quads')
const textPtr = alloc(Math.max(textBytes, 1))
assert.equal(e.text_base(handle, textPtr, textBytes), textBytes, 'text_base copies the text plane')
const ctrlPtr = alloc(controls * STRIDE.control)
assert.equal(e.read_surface_controls(handle, ctrlPtr, controls), controls, 'read_surface_controls')

assert.equal(e.close_surface(handle), 1, 'close returns true')
assert.equal(e.step_surface(handle, 2_000_000n, 1, 0, 0, 0, headerPtr, HEADER_WORDS), 0, 'closed handle rejected')
assert.equal(Number(e.read_cmds(handle, cmdsPtr, need)), 0, 'closed handle has no commands')
console.log(`smoke ok: ${quads} quads, ${need} command words, ${textBytes} text bytes`)
