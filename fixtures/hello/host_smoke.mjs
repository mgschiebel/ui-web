// Dev-only smoke test for the two host helpers: the file-save queue (Blob/anchor in the browser,
// an injected save here) and the WebAuthn bridge (JSON options in, JSON response out through the
// same request/deliver path as fetch).
//   node fixtures/hello/host_smoke.mjs fixtures/hello/hello.wasm
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { pumpDownloads, pumpRequests, webauthn } from './bootstrap.js'

const bytes = await readFile(process.argv[2] ?? '/home/mike/projects/ui-web/fixtures/hello/hello.wasm')
const { instance } = await WebAssembly.instantiate(bytes, {})
const e = instance.exports
const alloc = n => { const p = e.blood_alloc(n, 16) >>> 0; assert.ok(p > 0); return p }
const handle = e.open_surface(360, 320, 0)
const hp = alloc(128)
const dv = () => new DataView(e.memory.buffer)
const step = (kind, a = 0, b = 0) => assert.equal(e.step_surface(handle, BigInt(Date.now()) * 1000n, kind, 0, a, b, hp, 32), 1)
const label = name => {
  const nctrl = dv().getUint32(hp + 44, true)
  const cp = alloc(Math.max(nctrl, 1) * 64)
  e.read_surface_controls(handle, cp, nctrl)
  const nb = dv().getUint32(hp + 48, true)
  const np = alloc(Math.max(nb, 1))
  e.read_surface_names(handle, np, nb)
  for (let i = 0; i < nctrl; i++) {
    const d = dv()
    const at = d.getUint32(cp + i * 64 + 32, true)
    const len = d.getUint32(cp + i * 64 + 36, true)
    if (new TextDecoder().decode(new Uint8Array(e.memory.buffer, np + at, len)) !== name) continue
    const x = Math.round((d.getFloat32(cp + i * 64 + 16, true) + d.getFloat32(cp + i * 64 + 24, true) / 2) * 16)
    const y = Math.round((d.getFloat32(cp + i * 64 + 20, true) + d.getFloat32(cp + i * 64 + 28, true) / 2) * 16)
    return [x, y]
  }
  throw Error(`no control ${name}`)
}
const click = name => { const [x, y] = label(name); step(4, x, y); step(5, x, y) }

step(1)
// --- file saves -------------------------------------------------------------------------------
click('Save')
assert.equal(Number(e.download_count(handle)), 1, 'app queued a save')
const saved = []
assert.equal(pumpDownloads(e, handle, (name, mime, data) => saved.push({ name, mime, data })), 1)
assert.equal(saved.length, 1)
assert.equal(saved[0].name, 'hello.txt')
assert.equal(saved[0].mime, 'text/plain')
assert.equal(saved[0].data.length, 0, 'save carries the current app value (empty here)')
assert.equal(Number(e.download_count(handle)), 0)

// --- WebAuthn ---------------------------------------------------------------------------------
const json = new TextEncoder().encode(JSON.stringify({ challenge: 'AQID', user: { id: 'BAUG', name: 'a' } }))
const kind = new TextEncoder().encode('create')
const jp = alloc(json.length); new Uint8Array(e.memory.buffer, jp, json.length).set(json)
const kp = alloc(kind.length); new Uint8Array(e.memory.buffer, kp, kind.length).set(kind)
assert.ok(e.debug_webauthn(handle, kp, kind.length, jp, json.length) > 0n, 'queued a WebAuthn request')

let seen = null
const creds = {
  async create(opts) {
    seen = opts.publicKey
    return {
      id: 'cred-1',
      rawId: new Uint8Array([1, 2, 3]).buffer,
      type: 'public-key',
      response: { clientDataJSON: new Uint8Array([9, 9]).buffer, attestationObject: new Uint8Array([7]).buffer },
    }
  },
}
assert.equal(await pumpRequests(e, handle, undefined, creds), 1, 'one WebAuthn reply delivered')
// Options crossed into JS with base64url decoded to bytes.
assert.deepEqual([...new Uint8Array(seen.challenge)], [1, 2, 3])
assert.deepEqual([...new Uint8Array(seen.user.id)], [4, 5, 6])
// The response came back through the bridge as JSON with base64url fields.
const name = () => { const n = Number(e.app_name(handle, 0, 0)); const p = alloc(Math.max(n, 1)); e.app_name(handle, p, n); return new TextDecoder().decode(new Uint8Array(e.memory.buffer, p, n)) }
const reply = JSON.parse(name())
assert.equal(reply.id, 'cred-1')
assert.equal(reply.rawId, 'AQID')
assert.equal(reply.response.attestationObject, 'Bw')
assert.equal(reply.response.clientDataJSON, 'CQk')

// A missing platform authenticator surfaces as an error payload, not a crash.
const noCreds = { async create() { throw Error('not allowed') } }
assert.ok(await webauthn(noCreds, 'create', { challenge: 'AQID' }).then(() => false, err => err.message === 'not allowed'))

assert.equal(e.close_surface(handle), 1)
console.log(`host helpers ok: saved ${saved[0].name} (${saved[0].mime}), webauthn id ${reply.id}, rawId ${reply.rawId}`)
