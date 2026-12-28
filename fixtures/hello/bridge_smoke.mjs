// Dev-only smoke test for the async host bridge: the fixture app queues a GET when its
// `Fetch` button is clicked, this script plays the bootstrap role with a stub fetch, and the
// delivered body must reach the app's state and the next painted frame.
//   blood build fixtures/hello --target wasm32-unknown-unknown --emit cdylib -o fixtures/hello/hello.wasm
//   node fixtures/hello/bridge_smoke.mjs fixtures/hello/hello.wasm
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { pumpRequests } from './bootstrap.js'

const bytes = await readFile(process.argv[2] ?? '/home/mike/projects/ui-web/fixtures/hello/hello.wasm')
const { instance } = await WebAssembly.instantiate(bytes, {})
const e = instance.exports
const alloc = n => { const p = e.blood_alloc(n, 16) >>> 0; assert.ok(p > 0); return p }
const handle = e.open_surface(360, 320, 0)
const hp = alloc(128)
const step = (kind, a = 0, b = 0) => assert.equal(e.step_surface(handle, BigInt(Date.now()) * 1000n, kind, 0, a, b, hp, 32), 1, `step ${kind}`)
const header = () => new DataView(e.memory.buffer)

step(1)
// Find the Fetch button by name: controls carry label offsets into the names plane.
const nctrl = header().getUint32(hp + 44, true)
const namesBytes = header().getUint32(hp + 48, true)
const ctrlPtr = alloc(nctrl * 64)
assert.equal(e.read_surface_controls(handle, ctrlPtr, nctrl), nctrl)
const namesPtr = alloc(Math.max(namesBytes, 1))
assert.equal(e.read_surface_names(handle, namesPtr, namesBytes), namesBytes)
const label = i => {
  const dv = new DataView(e.memory.buffer)
  const at = dv.getUint32(ctrlPtr + i * 64 + 32, true)
  const len = dv.getUint32(ctrlPtr + i * 64 + 36, true)
  return new TextDecoder().decode(new Uint8Array(e.memory.buffer, namesPtr + at, len))
}
let fetchBtn = null
for (let i = 0; i < nctrl; i++) if (label(i) === 'Fetch') fetchBtn = i
assert.ok(fetchBtn !== null, `Fetch button found (labels: ${[...Array(nctrl)].map((_, i) => label(i)).join(',')})`)
const dv0 = new DataView(e.memory.buffer)
const bx = dv0.getFloat32(ctrlPtr + fetchBtn * 64 + 16, true) + dv0.getFloat32(ctrlPtr + fetchBtn * 64 + 24, true) / 2
const by = dv0.getFloat32(ctrlPtr + fetchBtn * 64 + 20, true) + dv0.getFloat32(ctrlPtr + fetchBtn * 64 + 28, true) / 2
step(4, Math.round(bx * 16), Math.round(by * 16))
step(5, Math.round(bx * 16), Math.round(by * 16))
assert.equal(Number(e.request_count(handle)), 1, 'app queued a request')

// Play bootstrap: stub fetch, then let pumpRequests deliver it back through the module.
const calls = []
const stub = async (url, init) => { calls.push([url, init.method]); return { status: 200, text: async () => 'fetched body' } }
assert.equal(await pumpRequests(e, handle, stub), 1, 'one reply delivered')
assert.deepEqual(calls, [['https://example.test/hello', 'GET']])
assert.equal(Number(e.request_count(handle)), 0)

// The delivery hook turned the body into app state. Painting it is a known open gap (see
// docs/exports.md), so this asserts the state the app holds, not the frame text.
const appName = () => {
  const n = Number(e.app_name(handle, 0, 0))
  const p = alloc(Math.max(n, 1))
  e.app_name(handle, p, n)
  return new TextDecoder().decode(new Uint8Array(e.memory.buffer, p, n))
}
assert.equal(appName(), 'fetched body', 'delivery hook reached app state')
step(1)
assert.equal(appName(), 'fetched body', 'app state persists across a frame')
const finalName = appName()
// Painted proof: the frame drawn after delivery must carry the body as a text run.
const runsCount = header().getUint32(hp + 20, true)
const runsPtr = alloc(Math.max(runsCount, 1) * 64)
assert.equal(e.read_surface_runs(handle, runsPtr, runsCount), runsCount, 'runs copied')
const tlen = header().getUint32(hp + 40, true)
const tptr = alloc(Math.max(tlen, 1))
assert.equal(e.text_base(handle, tptr, tlen), tlen)
const dec = new TextDecoder()
const runTexts = []
for (let i = 0; i < runsCount; i++) {
  const d = new DataView(e.memory.buffer)
  const off = d.getUint32(runsPtr + i * 64 + 32, true)
  const len = d.getUint32(runsPtr + i * 64 + 36, true)
  if (off + len <= tlen) runTexts.push(dec.decode(new Uint8Array(e.memory.buffer, tptr + off, len)))
}
assert.ok(runTexts.includes('fetched body'), `painted run carries the body (runs: ${JSON.stringify(runTexts)})`)
assert.equal(e.close_surface(handle), 1)
console.log(`bridge ok: ${calls.length} fetch, app state ${JSON.stringify(finalName)}`)
