// Dev-only smoke test for the generated keyboard mapping: printable keys keep their scalar,
// named keys and F-keys map to the ui.engine.mac_key table, and text chords are classified
// correctly. Also drives the wasm module: click the field, send the EV_TEXT frames the
// bootstrap would send, and assert the typed text reaches the frame.
//   node fixtures/hello/keyboard_smoke.mjs fixtures/hello/hello.wasm
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { keyCode, isText } from './bootstrap.js'

const ev = (key, mods = {}) => ({ key, metaKey: false, ctrlKey: false, altKey: false, ...mods })

// The regression: printable keys used to fall through the ?? chain to 0.
assert.equal(keyCode(ev('a')), 97)
assert.equal(keyCode(ev('A')), 65)
assert.equal(keyCode(ev('7')), 55)
assert.equal(keyCode(ev('ä')), 228)
// Named keys and F-keys keep the ui.engine.mac_key table.
assert.equal(keyCode(ev('Tab')), 9)
assert.equal(keyCode(ev('Enter')), 13)
assert.equal(keyCode(ev('Escape')), 27)
assert.equal(keyCode(ev('Backspace')), 127)
assert.equal(keyCode(ev(' ')), 32)
assert.equal(keyCode(ev('ArrowDown')), 63233)
assert.equal(keyCode(ev('F1')), 63236)
assert.equal(keyCode(ev('F12')), 63247)
assert.equal(keyCode(ev('Shift')), 0, 'modifier keys have no code')

// Text classification: plain and shifted characters type; Cmd/Ctrl chords do not; AltGr does.
assert.ok(isText(ev('a')))
assert.ok(isText(ev('A')))
assert.ok(isText(ev('Z', { altKey: true })), 'Option on macOS produces text')
assert.ok(isText(ev('ł', { ctrlKey: true, altKey: true, getModifierState: () => true })), 'AltGr types')
assert.ok(!isText(ev('a', { ctrlKey: true })), 'Ctrl+A is a chord')
assert.ok(!isText(ev('a', { metaKey: true })), 'Cmd+A is a chord')
assert.ok(!isText(ev('Enter')), 'named keys are not text')

// End to end through the module: focus the field, then type the scalars the bootstrap sends.
const bytes = await readFile(process.argv[2] ?? '/home/mike/projects/ui-web/fixtures/hello/hello.wasm')
const { instance } = await WebAssembly.instantiate(bytes, {})
const e = instance.exports
const alloc = n => { const p = e.blood_alloc(n, 16) >>> 0; assert.ok(p > 0); return p }
const handle = e.open_surface(360, 320, 0)
const hp = alloc(128)
const dv = () => new DataView(e.memory.buffer)
const step = (kind, a = 0, b = 0) => assert.equal(e.step_surface(handle, BigInt(Date.now()) * 1000n, kind, 0, a, b, hp, 32), 1)
step(1)
// Click the text field (role 8) to focus it.
const nctrl = dv().getUint32(hp + 44, true)
const cp = alloc(Math.max(nctrl, 1) * 64)
e.read_surface_controls(handle, cp, nctrl)
let fx = null
for (let i = 0; i < nctrl; i++) {
  const d = dv()
  if (d.getUint8(cp + i * 64 + 56) === 8) {
    fx = Math.round((d.getFloat32(cp + i * 64 + 16, true) + d.getFloat32(cp + i * 64 + 24, true) / 2) * 16)
    const fy = Math.round((d.getFloat32(cp + i * 64 + 20, true) + d.getFloat32(cp + i * 64 + 28, true) / 2) * 16)
    step(4, fx, fy)
    step(5, fx, fy)
  }
}
assert.ok(fx !== null, 'field focused')
for (const ch of ['H', 'i', '!']) step(8, 0, ch.codePointAt(0))
step(1)
const tlen = dv().getUint32(hp + 40, true)
const tp = alloc(Math.max(tlen, 1))
assert.equal(e.text_base(handle, tp, tlen), tlen)
const text = new TextDecoder().decode(new Uint8Array(e.memory.buffer, tp, tlen))
assert.ok(text.includes('Hi!'), `typed text reached the frame (saw ${JSON.stringify(text)})`)
assert.equal(e.close_surface(handle), 1)
console.log(`keyboard ok: a=97, F12=63247, typed ${JSON.stringify(text.slice(0, 24))}`)
