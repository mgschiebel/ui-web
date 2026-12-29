// Dev-only smoke test for the accessibility mirror: decodes the real controls + names planes from
// the built wasm module and drives createA11yMirror/syncA11yMirror against a minimal fake DOM.
// Not a deliverable.
//   blood build fixtures/hello --target wasm32-unknown-unknown --emit cdylib -o /tmp/hello.wasm
//   node fixtures/hello/a11y_smoke.mjs /tmp/hello.wasm
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import {
  readA11y, createA11yMirror, syncA11yMirror,
  A11Y_ACT_PRESS, A11Y_ACT_FOCUS, A11Y_CHECKED, A11Y_EXPANDED, A11Y_SELECTED,
  A11Y_DISABLED, A11Y_SELECTABLE, A11Y_READ_ONLY,
} from './bootstrap.js'

const bytes = await readFile(process.argv[2] ?? '/tmp/hello.wasm')
const { instance } = await WebAssembly.instantiate(bytes, {})
const e = instance.exports
const alloc = n => { const p = e.blood_alloc(n, 16) >>> 0; assert.ok(p > 0); return p }

class FakeElement {
  constructor(doc, tag) {
    this.ownerDocument = doc
    this.tagName = tag.toUpperCase()
    this.attrs = {}
    this.children = []
    this.style = {}
    this.listeners = {}
    this.parent = null
    this.value = ''
    this.type = ''
    this.textContent = ''
    this.uiwebId = 0n
  }
  setAttribute(k, v) { this.attrs[k] = String(v) }
  getAttribute(k) { return Object.hasOwn(this.attrs, k) ? this.attrs[k] : null }
  removeAttribute(k) { delete this.attrs[k] }
  appendChild(child) { child.parent = this; this.children.push(child); return child }
  remove() { if (this.parent) { this.parent.children = this.parent.children.filter(c => c !== this); this.parent = null } }
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn) }
  removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] ?? []).filter(f => f !== fn) }
  contains(node) { return !!node && (node === this || this.children.some(c => c.contains(node))) }
  closest(sel) {
    let el = this
    while (el) {
      if (sel === '[data-uiweb-node]' && el.attrs['data-uiweb-node'] != null) return el
      el = el.parent
    }
    return null
  }
  getBoundingClientRect() { return { left: 10, top: 20, width: 360, height: 320 } }
  focus() { this.ownerDocument.activeElement = this }
  blur() { if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = null }
  dispatch(type, ev = {}) {
    if (!ev.target) ev.target = this
    ev.preventDefault ??= () => {}
    for (const fn of [...(this.listeners[type] ?? [])]) fn(ev)
    if (this.parent) this.parent.dispatch(type, ev)
  }
}

class FakeDocument {
  constructor() {
    this.body = new FakeElement(this, 'body')
    this.activeElement = null
  }
  createElement(tag) { return new FakeElement(this, tag) }
}

const doc = new FakeDocument()
const canvas = doc.createElement('canvas')
doc.body.appendChild(canvas)

const handle = e.open_surface(360, 320, 0)
assert.ok(handle)
const headerPtr = alloc(32 * 4)
assert.equal(e.step_surface(handle, 1_000_000n, 1, 0, 0, 0, headerPtr, 32), 1)

const buf = {}
const nodes = readA11y(e, handle, buf)
assert.equal(nodes.length, 4, 'four controls in the fixture frame')
const button = nodes.find(n => n.role === 7 && n.label === 'Arm')
const field = nodes.find(n => n.role === 8 && n.label === 'Name')
assert.ok(button, 'button control')
assert.ok(field, 'field control')
assert.ok(button.w > 0 && button.h > 0, 'button has a box')

const actions = []
const mirror = createA11yMirror(canvas, { label: 'Test app', onAction: (kind, id) => actions.push([kind, id]) })
assert.ok(mirror, 'mirror created')
assert.equal(mirror.root.getAttribute('role'), 'group')
assert.equal(mirror.root.getAttribute('aria-label'), 'Test app')
assert.equal(mirror.root.getAttribute('tabindex'), '0')
assert.equal(canvas.getAttribute('aria-hidden'), 'true')
canvas.setAttribute('tabindex', '0')
const second = createA11yMirror(canvas, {})
assert.equal(canvas.getAttribute('tabindex'), null, 'mirror owns the tab stop')
second.destroy()
assert.equal(canvas.getAttribute('tabindex'), '0', 'destroy restores the canvas tab stop')
canvas.removeAttribute('tabindex')

syncA11yMirror(mirror, nodes, false)
assert.equal(mirror.items.size, 4, 'one element per control')
const arm = mirror.items.get(String(button.id))
assert.equal(arm.getAttribute('role'), 'button')
assert.equal(arm.getAttribute('aria-label'), 'Arm')
assert.equal(arm.getAttribute('tabindex'), '-1')
assert.equal(arm.style.left, '10px', 'x is canvas offset + control x')
assert.equal(arm.style.top, `${20 + button.y}px`, 'y is canvas offset + control y')
assert.equal(arm.style.width, `${button.w}px`)
assert.equal(arm.style.height, `${button.h}px`)
const name = mirror.items.get(String(field.id))
assert.equal(name.tagName, 'INPUT', 'fields use a real input so the value is exposed')
assert.equal(name.getAttribute('aria-label'), 'Name')
assert.equal(name.getAttribute('role'), null, 'input keeps its implicit textbox role')

// Screen-reader activation and focus arrive as EV_A11Y_ACTION payloads.
name.dispatch('focusin')
name.dispatch('focusin')
assert.deepEqual(actions, [[A11Y_ACT_FOCUS, field.id]], 'focus is reported once')
name.dispatch('click', { detail: 0 })
assert.deepEqual(actions.at(-1), [A11Y_ACT_PRESS, field.id], 'synthesized click activates')
name.dispatch('click', { detail: 1 })
assert.equal(actions.length, 2, 'pointer click is not activated twice')

// Flags and sets map onto ARIA state attributes.
syncA11yMirror(mirror, [{
  id: 1n, parent: 0n, x: 1, y: 2, w: 10, h: 10, posInSet: 2, setSize: 5,
  role: 9, flags: A11Y_CHECKED | A11Y_EXPANDED | A11Y_SELECTED | A11Y_DISABLED | A11Y_SELECTABLE | A11Y_READ_ONLY,
  label: 'Dark', value: '',
}], false)
const sw = mirror.items.get('1')
assert.equal(sw.getAttribute('role'), 'switch')
assert.equal(sw.getAttribute('aria-checked'), 'true')
assert.equal(sw.getAttribute('aria-expanded'), 'true')
assert.equal(sw.getAttribute('aria-selected'), 'true')
assert.equal(sw.getAttribute('aria-disabled'), 'true')
assert.equal(sw.getAttribute('aria-readonly'), 'true')
assert.equal(sw.getAttribute('aria-posinset'), '2')
assert.equal(sw.getAttribute('aria-setsize'), '5')
syncA11yMirror(mirror, [{ id: 2n, parent: 0n, x: 0, y: 0, w: 10, h: 10, posInSet: 0, setSize: 0, role: 10, flags: 0, label: 'Settings', value: '' }], true)
assert.equal(mirror.items.get('2').getAttribute('aria-modal'), 'true')
assert.equal(mirror.items.size, 1, 'departed controls are removed')

// Typing through the wasm input path updates the field mirror's value.
syncA11yMirror(mirror, nodes, false)
const fieldEl = mirror.items.get(String(field.id))
const cx = Math.round((field.x + field.w / 2) * 16), cy = Math.round((field.y + field.h / 2) * 16)
assert.equal(e.step_surface(handle, 2_000_000n, 4, 0, cx, cy, headerPtr, 32), 1, 'pointer down')
assert.equal(e.step_surface(handle, 3_000_000n, 5, 0, cx, cy, headerPtr, 32), 1, 'pointer up')
assert.equal(e.step_surface(handle, 4_000_000n, 8, 0, 0, 90 /* Z */, headerPtr, 32), 1, 'text')
const typed = readA11y(e, handle, buf)
const typedField = typed.find(n => n.role === 8)
assert.equal(typedField.value, 'Z')
syncA11yMirror(mirror, typed, false)
assert.equal(fieldEl.value, 'Z', 'mirror input carries the field value')

mirror.destroy()
assert.equal(canvas.getAttribute('aria-hidden'), null, 'destroy restores the canvas')
assert.equal(doc.body.children.length, 1, 'overlay removed')
assert.equal(e.close_surface(handle), 1)
console.log(`a11y ok: ${typed.length} controls, roles/names/positions, action + value mapping`)
