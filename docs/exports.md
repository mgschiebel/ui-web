# The `@export` layer

The wasm module the bootstrap drives. Signatures follow upstream `pkg/ui/web` `window.js` exactly
(`docs/abi-v2.md` § Export surface), so the host stays drop-in.

## Where the exports live

`uiweb` is generic and owns no module: a consumer with one app and one window supplies the
non-generic exports. This repo's `fixtures/hello` package is that consumer, and is the reference
implementation of this contract.

## Handle retention: `std.hot`

A wasm module has no mutable statics and `std.ffi.Ptr`/`MutPtr` only read and write `Copy` values,
so the open window is retained in a `std.hot` box — the same pattern upstream
`tools/ui-preview/frame.blood` uses at Blood v0.0.25:

```blood
@export("open_surface")
pub fn open_surface(width: f32, height: f32, reduced: bool) -> u64 {
    std.hot.box_new<State>(State { app: App { .. }, surface: ui.web.Surface.open<Msg>(width, height, reduced), .. })
}

@export("close_surface")
pub fn close_surface(handle: u64) -> bool { std.hot.try_box_drop<State>(handle) }

@export("step_surface")
pub fn step_surface(handle: u64, now_ns: u64, kind: u32, mods: u32, a: i32, b: i32, mut header: [u32]) -> u32 {
    let .Some(s) = std.hot.try_box_take<State>(handle) else { return 0u32 }
    defer { std.hot.box_put<State>(handle, move s) }
    ..
}
```

`try_box_take` fails for an unknown or already closed handle, so every export answers `0`/`false`
instead of touching freed state, and `defer box_put` restores the state on every exit path.

## Exports

| Export | Signature | Notes |
| --- | --- | --- |
| `open_surface` | `(width: f32, height: f32, reduced: u32) -> u64` | `0` = failure. |
| `step_surface` | `(handle, now_ns, kind, mods, a, b, header: [u32]) -> u32` | Writes `HEADER_WORDS`; `1` = ok. |
| `edit_surface` | `(handle, id, now_ns, basis, command, anchor, caret, data: [u8]) -> u32` | `0` = rejected. |
| `read_surface_<plane>` | `(handle, out: [T]) -> u32` | Items written, or the required count when `out` is short. |
| `read_cmds` | `(handle, out: [u32]) -> u64` | Words written, or the required word count when short. |
| `text_base` | `(handle, out: [u8]) -> u32` | Copies the text plane the `CMD_TEXT` ranges index. |
| `close_surface` | `(handle) -> bool` | `false` for an unknown handle. |

Planes are the twelve of `docs/abi-v2.md`; `read_surface_*` forwards to `ui.web.Surface.copy_*` and
`read_cmds` to `uiweb.CmdBuf.copy_into`. Everything is copy-into-caller-buffer, matching upstream.

`text_base` copies rather than returning a pointer: Blood 0.0.25 has no address-of for a heap
value, so the executor pulls the text plane into its own buffer once per frame and resolves
`CMD_TEXT` `(offset, length)` against that copy. This is the one signature that differs from the
sketch in the earlier plans, and the copy costs the same walk `read_surface_text` already does.

## Smoke test (dev-only)

```sh
blood build fixtures/hello --target wasm32-unknown-unknown --emit cdylib -o /tmp/hello.wasm
node fixtures/hello/smoke.mjs /tmp/hello.wasm
node fixtures/hello/resize_smoke.mjs /tmp/hello.wasm
node fixtures/hello/a11y_smoke.mjs /tmp/hello.wasm
```

`fixtures/hello/smoke.mjs` is dev tooling, not shipped source (excluded in `purity.config.blood`).
It asserts the module is import-free, then drives `open_surface -> step_surface -> read_cmds ->
read_surface_quads -> read_surface_controls -> text_base -> close_surface`, checks the ABI word and
plane counts, that the command stream opens with `SET_TRANSFORM`/`CLEAR`, and that a closed handle
is rejected. `blood test` runs the same path natively from `fixtures/hello/hello_tests.blood`.

## Generated bootstrap

`packages/uiweb/bootstrap.blood` emits the whole browser side as text — `tools/emit` writes it:

```sh
blood build emit.main -o /tmp/emit && /tmp/emit      # writes fixtures/hello/{bootstrap.js,index.html}
blood build fixtures/hello --target wasm32-unknown-unknown --emit cdylib -o fixtures/hello/hello.wasm
```

The emitted ES module is the only JavaScript this repo ships, and it is an artifact: delete it and
`tools/emit` reproduces it byte for byte. It contains

- an import-free wasm loader (`WebAssembly.Module.imports` must be empty) that owns the header,
  command and text buffers and nothing else;
- `execute(ctx, dv, base, words, text)` — the command table, one `switch` case per `cmd.blood` tag,
  with the tag numbers, `CMD_WORDS`/`CMD_BYTES`, face table and event codes interpolated from the
  Blood source (`default:` throws, so an unknown tag fails loudly);
- `start({ wasm, canvas, onError })` — open, frame loop with wakeup scheduling (`FLAG_ANIMATING` →
  `requestAnimationFrame`, `FLAG_HAS_DEADLINE` → `setTimeout`), `read_cmds`/`text_base` buffer
  growth, `close_surface` on stop, and pointer/wheel/key listeners that forward `EV_*` codes.

No layout, clip or paint decision lives in the emitted code: the executor formats colors
(`rgba8` → CSS), substitutes font sizes into the face table and dispatches. Input payload mapping
is marked provisional in the generated source until `ui.Window.input` is documented for hosts.

`fixtures/hello/index.html` is the runnable fixture (serve the directory over HTTP so the module and
wasm load), and `fixtures/hello/executor_smoke.mjs` runs the emitted executor in node against the
built module with a recording context, asserting the transform, clear, fills, substituted fonts and
the painted button label.

## Input, resize and DPR

Host events carry their payload in the `HostEvent.a`/`b` words, in the encodings
`ui.engine.HostEvent.input` decodes (`window/core.blood`):

| Event | `mods` | `a` | `b` |
| --- | --- | --- | --- |
| `EV_RESIZE` (2) | — | width × 16 | height × 16 |
| `EV_MOVE` (3), `EV_DOWN` (4), `EV_UP` (5) | modifier bits | x × 16 | y × 16 |
| `EV_SCROLL` (6) | `WHEEL_PRECISE` for pixel deltas, plus mods | Δx × 16 | Δy × 16 |
| `EV_KEY` (7) | mods + `MOD_REPEAT` on auto-repeat | `ui.engine.mac_key` code | — |
| `EV_TEXT` (8) | mods + `MOD_REPEAT` | — | produced Unicode scalar |
| `EV_KEY_UP` (18) | mods | — | raw key code |

Coordinates are points in 1/16 units (`HostEvent.input` divides by 16). Modifier bits are
`mac_mods`: 0 cmd, 1 shift, 2 option, 3 ctrl, so the emitted bootstrap maps
`metaKey/shiftKey/altKey/ctrlKey` onto them. Key codes mirror `ui.engine.mac_key`: named keys
(`Tab` 9, `Enter` 13, `Escape` 27, `Backspace` 127, `Space` 32, arrows 63232-63235,
`Insert/Delete/Home/End/PageUp/PageDown` 63271-63277), `F1..F12` 63236-63247, and every other
printable key as its lowercase Unicode scalar.

DPR and resize: `open_surface` takes CSS points; the emitted bootstrap sizes the canvas backing
store to `css × devicePixelRatio`, calls `set_viewport(handle, w, h, dpr)` so Blood paints with
that device scale, and watches the element with `ResizeObserver`, re-calling `set_viewport` and
sending `EV_RESIZE`. A consumer therefore needs one export beyond the wire ABI:

| Export | Signature | Notes |
| --- | --- | --- |
| `set_viewport` | `(handle, width: f32, height: f32, scale: f32) -> u32` | CSS size and pixel ratio for later frames; also resizes the layout viewport. |

`set_viewport` must move the scene's layout viewport (`uiweb.Surface.resize`), not only the paint
size. A host that only records the new width and height keeps painting the last layout scaled up,
which is what a live window resize looked like before v0.3.3. The generated bootstrap still sends
`EV_RESIZE`; either path re-lays out, so a host may rely on the export or the event (sending both
costs one repeated relayout on the resize frame, not a wrong frame). A consumer whose `set_viewport`
only stores the paint size (Skaldsaga's v0.3.2 export does) needs the one-line
`s.surface.resize(width, height)` when it upgrades.
`fixtures/hello/resize_smoke.mjs` drives the real observer and asserts the breakpoint tree changes
(wide rows disappear) without replaying the previous frame.

## Accessibility mirror (controls → DOM)

The wire already carries the toolkit's semantic tree: `controls` (plane 9) with role, flags, set
position and box, and `names` (plane 10) with label/value bytes. The generated bootstrap projects
that plane into a transparent DOM layer over the canvas, so Playwright snapshots and screen readers
see real controls instead of an opaque canvas. The canvas remains the only painter and the mirror is
pixel-identical (verified by comparing screenshots with the layer attached and removed).

- `packages/uiweb/a11y.blood` pins the role wire values and maps each to an element tag + ARIA role
  (`role_spec`); `bootstrap.blood` interpolates the same table into `ROLES`, so no role decision is
  made in JavaScript. Text fields become a real `<input>` (implicit textbox) so the value is exposed;
  every other role is a `div` with its ARIA role.
- `start({ ..., a11y: false })` disables the layer; `a11yLabel` names the wrapper group. `start`
  returns the mirror as `mirror` for tests.
- `readA11y(e, handle, buf)` pulls the controls/names planes (reusing caller buffers) into
  `{ id, parent, x, y, w, h, label, value, role, flags, posInSet, setSize }` objects.
  `createA11yMirror(canvas, opts)` / `syncA11yMirror(mirror, nodes, modal)` maintain keyed elements:
  one per node id, repositioned at `canvasRect + control rect`, removed when the node leaves.
- The layer is `position: fixed` over the viewport, `pointer-events: none` itself, and its children
  are transparent (no background, border, text ink, caret or outline), so the canvas frame is
  unchanged. `aria-hidden` is set on the canvas while the layer exists and restored on `destroy()`.
  The wrapper takes over the canvas's `tabindex` (and outlines itself off), so Tab lands on
  `group "Application"` rather than an unnamed bitmap; `destroy()` restores the canvas attribute.
- Children set `tabindex="-1"` (out of the Tab order; the canvas keeps its keyboard model) but are
  exposed to assistive tech. Pointer and key events on mirror elements bubble to the same input
  handlers as canvas events, with client coordinates translated to canvas points, so a click or
  drag on a mirrored button/field follows the identical `EV_DOWN`/`EV_MOVE`/`EV_UP` path.
  A synthesized activation (`click` with `detail === 0`, which is what screen readers and Playwright
  dispatch) becomes `EV_A11Y_ACTION` with `A11Y_ACT_PRESS`; focus becomes `A11Y_ACT_FOCUS` with the
  node id split across `a`/`b`.
- ARIA state comes from the wire flags: checked → `aria-checked` (switch/radio), selected →
  `aria-selected`, expanded → `aria-expanded` (set-only; the wire has no collapsed bit), disabled →
  `aria-disabled`, readOnly → `aria-readonly`, pos/set → `aria-posinset`/`aria-setsize`, heading →
  `aria-level=2`, and a visible modal dialog gets `aria-modal` from `FLAG_MODAL`.

`fixtures/hello/a11y_smoke.mjs` (dev-only, excluded from purity) decodes the real wasm planes and
asserts roles, names, boxes, flag attributes, focus/press actions, field value updates, and removal.
Headlessly, a Playwright snapshot of the fixture lists `button "Arm"`, `Fetch`, `Save`, `W` and
`textbox "Name"` inside `group "Application"`; clicking or typing through those refs drives the same
wasm frames, and screenshots with the layer attached and removed are byte-identical.

## Headless-browser smoke (dev-only)

```sh
cd fixtures/hello && python3 -m http.server 8791   # then open http://127.0.0.1:8791/index.html
```

Verified in headless Chromium: the page loads the emitted module and the built wasm, the frame
paints (the fixture's `Arm` label renders, `fixtures/hello/headless.png`), a click lands on the
canvas without errors, and the only console message is a missing `favicon.ico`. Input and edit
frames are covered headlessly in node as well: `executor_smoke.mjs` clicks the text field through
the wasm boundary, types `Z`, re-executes the resulting command stream and asserts the `fillText`
lands inside the field rect (so the strip visibly shows the typed value); `blood test` asserts the
click focuses the field, `edit_surface(..., TYPE, ...)` commits text into the text plane, and a
visible run inside the field box paints it.

## Text, IME and pointer drag

- **Typed characters go out as `EV_TEXT`** (`b` = the produced scalar, `ev.key` so Shift and AltGr
  layout are already applied); named keys and modifier chords go out as `EV_KEY`. A focused
  single-line field types both (`ui.KeyIn.Char` in `step.blood`), and the bootstrap never sends
  both for one keypress, so nothing double-types.
- **Single-line field values are painted by the canvas.** Upstream `ui.web` drops a field's value
  run from the stream because an HTML `<input>` overlay paints it. ui-web has no such overlay, so
  v0.3.4 keeps non-empty single-line field spans in the run stream and only suppresses their
  caret/selection quads. The text plane already carried the value since v0.3.2; before this fix the
  painted strip stayed empty. `executor_smoke.mjs` asserts a `fillText` for the typed value inside
  the field control's rect, and `hello_tests.blood` asserts a visible run inside the field box.
- **Paste / drop** (`beforeinput` with data) is routed as one `EV_TEXT` per scalar: the browser host
  has no clipboard-text channel into `step_surface`, and the field-level paste path is
  `edit_surface(..., PASTE, ...)` driven by the editor bridge.
- **IME preedit (`EV_PREEDIT`) is not wired.** Its payload is the preedit text, and `step_surface`
  has no payload channel (`ime_input(ev, text)` needs the string). Browser IME therefore commits
  through `edit_surface(..., COMMIT, ...)`; drawing a preedit inside the canvas needs a new export
  carrying the text, which is a wire change and out of scope for ABI v2.
- **Pointer drag**: `pointerdown` captures the pointer (`setPointerCapture`), focuses the canvas and
  sends `EV_DOWN`; every `pointermove` while captured sends `EV_MOVE` (which is what drives drag
  selection in `ui`), `pointerup` releases capture and sends `EV_UP`, `pointercancel` sends `EV_UP`
  so a cancelled drag cannot leave the surface pressed, and `pointerleave` only reports the exit when
  no drag is active.
- **Modifier mapping** follows `ui.engine.mac_mods`: on macOS `metaKey` is Cmd and `ctrlKey` is Ctrl;
  everywhere else `ctrlKey` is Cmd and `metaKey` is Ctrl, so one keybinding table serves all three
  native hosts.

## Fixture fills

The near-invisible button and field in the first headless screenshot were not a paint bug: the
command stream already carried `fill_style rgba(17,17,19,1)` for both quads and the executor filled
them correctly — the fixture's default dark theme is the same value as the page's `#111` background,
so the quads had no contrast. `fixtures/hello` now styles its panel, button and field explicitly
(`ui.Style.bg`/`radius`/`pad`), and the screenshot shows a panel, a raised rounded button and a
field well.

That investigation also found a real executor bug: `start()` passed the command-buffer *word*
count to `execute`, which iterates commands, so it walked ~12x past the stream into zeroed heap.
The loader then passed the buffer *capacity* (`cmdsCap / CMD_WORDS`), which is still wrong when a
frame is smaller than the last one: the reused buffer keeps the previous frame's tail and the
executor replays it. That is the phone Advisor drawer ghost — stale controls and text painted over
a smaller tree. The emitted loader now passes the count `read_cmds` returned for this frame
(`need / CMD_WORDS`), and `resize_smoke.mjs` shrinks across the fixture breakpoint to pin it; a
consumer no longer needs to zero the tail of `read_cmds`.

The other half is the Blood-side paint call: the scratch plane vectors only grow, and
`Surface.copy_*` leaves the tail of a reused buffer untouched, so `paint_frame` must receive this
frame's prefix (`plane.view_of()[0..header.n]`) rather than the whole vector. Otherwise the previous
frame's quads and runs are painted again even when the command count is right; the fixture's wide
breakpoint marker quad and the Settings action row are that tail. `fixtures/hello` slices all four
planes, and `resize_smoke.mjs` asserts the marker fill is gone. Skaldsaga's `exports.blood` (v0.3.2
passes the full vectors) needs the same prefix when it upgrades.

## Async host bridge (fetch)

The module cannot call JavaScript, so network I/O is a queue in and an inbox out:

- `uiweb.Bridge` (pure Blood) holds outbound `Request`s and delivered `Reply`s:
  `request(method, url, body) -> id`, `pending()`, `peek_request()`, `pop_request()`,
  `deliver(id, status, body) -> bool`, `undelivered()`, `pop_reply()`, and
  `drain(hook)` for the consumer's delivery hook.
- Consumer exports this fixture provides: `request_count(handle) -> u64`,
  `read_request(handle, out: [u8]) -> u32` (packed `[id u64][mlen][method][ulen][url][blen][body]`,
  returns the required length when `out` is short, and **peeks** so a short probe never consumes the
  request), `deliver_response(handle, id, status, body: [u8]) -> u32`.
- Generated JS: `pumpRequests(e, handle, fetchImpl = fetch)` pulls every pending request, runs the
  method/url/body through fetch (a failure becomes status 0 and the error text), and delivers the
  response body back as UTF-8. `start()` calls it after each frame when `opts.net !== false` and
  requests one more `EV_TICK` when something was delivered, so the app's next frame shows the reply.
- The app owns the policy: this fixture queues a `GET https://example.test/hello` when its `Fetch`
  button is pressed, and its delivery hook (`drain_replies`) copies the body into app state.

`fixtures/hello/bridge_smoke.mjs` (dev-only) plays the bootstrap with a stub fetch: it clicks
`Fetch`, asserts `request_count == 1`, asserts the stub was called with `GET` and the fixture URL,
has `pumpRequests` deliver the reply, and then steps a frame.

**Isolation result.** `app_name` (debug export) proves the delivery hook lands: after
`pumpRequests` the app holds `fetched body`, and it survives a frame. What does not happen is that
frame *painting* the new value: a button whose label is bound to the same app field also renders
empty on the frame right after delivery, while the stored state reads back correctly. So the bridge
protocol is complete and the remaining gap is that the draw pass after delivery sees the pre-delivery
`App`, not the hot-box state the debug export reads — narrowed to the fixture's take/drain/put order
around `s.app`, not to `uiweb.Bridge` or the fetch path (`uiweb.Bridge` is unit tested and
`bridge_smoke.mjs` asserts queue, stub fetch, delivery and app state).

### `uiweb.Surface` (ported) and `invalidate`

`ui` only rebuilds a view when the scene is dirty: change app state outside `App.on` (a delivered
fetch reply) and every later step reuses the first draft. `ui/step.blood` documents the required
call, `Scene.invalidate`, but upstream `ui.web.Surface` keeps its scene private and cannot be asked.

So this repo ports the surface: `packages/uiweb/surface.blood` is `pkg/ui/web/surface.blood`
(ui.web v0.0.25, MIT) with the same ABI v2 projection and one addition:

```blood
pub fn Surface.invalidate<Msg>(mut s: Surface<Msg>) -> () { s.win.invalidate() }
```

`uiweb.Host` and the fixture drive `uiweb.Surface`, and the fixture's delivery hook calls
`invalidate()` after copying a reply into app state, so the next step rebuilds.

Regression tests in `packages/uiweb/surface_tests.blood` pin both halves: a step after an
uninvalidated mutation keeps the first draft, and a step after `invalidate()` paints the new value;
`SurfaceWire` still measures `STRIDE_SURFACE` (64) and `HEADER_WORDS` stays 32.

`bridge_smoke.mjs` proves the whole loop and asserts the painted frame: after the stub fetch the
text **runs** (not just app state) include `fetched body`.

### Surface theme and field ink

`Surface.open` mirrors upstream and opens the window with the dark palette. Runs whose style sets
no `color` — including a field's typed value — take their ink from the window theme, so a host that
only paints light field backgrounds gets light text on them. Call `Surface.set_theme(theme)` in the
consumer's `open_surface` (before the first step) and after a theme switch; the next step rebuilds
and the same field value takes the new ink, `ui.tokens.Theme.Light` / `.Dark`. The consumer still
owns its token colors: `uiweb` only exposes the palette the toolkit uses for default ink and caret
contrast, not a theme system. A Paper consumer sets its `field` token to a light color and calls
`set_theme(.Light)`; the strip's background quad already follows `ui.Style.bg`, so only the ink
needed the host palette.

`fixtures/hello`'s `set_theme` export is the smoke hook (native `hello_tests.blood` asserts the
`Theme` run goes from `244` to `24` red).

### Field height is toolkit-owned

`ui.FieldSpec.h` defaults to `Fixed { pt: 34.0 }`; that default lives in `pkg/ui`, not in this
repo, so a 44 pt touch target is a consumer change: pass `ui.FieldSpec { h: .Fixed { pt: 44.0 } }`
or keep the 34 pt strip inside a 44 pt labelled frame. `uiweb` does not wrap or enlarge fields, and
the fixture stays at the default. For Skaldsaga this belongs in `skaldsaga.web.client`'s
`field_block`, not here.

## Keyboard mapping: two fixed bugs

- **Printable keydowns produced `keyCode` 0.** The emitted `keyCode` chained its branches with
  `??`: for a printable key the F-key branch evaluated to `0`, and `0 ?? scalar` is `0`, so the
  scalar fallback was unreachable. The generated function now spells the branches out — named key,
  F1..F12, then `ev.key.codePointAt(0)` — and is exported so `keyboard_smoke.mjs` pins it
  (`a` → 97, `A` → 65, `ä` → 228, `F12` → 63247, `Shift` → 0).
- **Keyup doubled typed characters.** `keyup` ran the same handler and sent `EV_TEXT` again, so one
  keypress typed twice. Text is now produced on keydown only; keyup still carries the release code
  in `EV_KEY_UP`'s `b`.

Text classification also covers layout input: `isText` accepts a single scalar that is not a
Cmd/Ctrl chord, and still treats AltGr as text (it sets `ctrlKey` on Windows and `altKey`
elsewhere, and `ev.key` already holds the produced character).

Verified in headless Chromium: click the canvas, Tab to the field, type `H`, `i`, `!` — the status
line and the field strip both show exactly `Hi!` (`fixtures/hello/headless-typing.png`), and
`keyboard_smoke.mjs` drives the same scalars through the wasm boundary in node (`typed "Hi!..."`).

## Host helpers: file saves and WebAuthn

Both reuse the queue-and-pull shape: the module cannot touch the DOM, so Blood queues a record and
the generated bootstrap drains it.

### File saves (`uiweb.Files`)

- Blood: `uiweb.Files` — `add(name, mime, bytes) -> id`, `pending()`, `peek()`, `pop()` (bytes are
  copied, so the caller's buffer can go away).
- Consumer exports: `download_count(handle) -> u64`, `read_download(handle, out: [u8]) -> u32`
  packed as `[id u64][nlen][name][mlen][mime][blen][bytes]`, peeking so a short probe never
  consumes the save.
- Generated JS: `pumpDownloads(e, handle, save = defaultSave)`; `defaultSave` builds a `Blob`, an
  object URL and a hidden anchor, clicks it and revokes the URL. `start()` drains the queue after
  every frame, and `opts.save` injects a different sink (the node smoke uses that).

### WebAuthn (`navigator.credentials`)

No new channel: a WebAuthn ceremony is a request on the existing bridge, with method `WEBAUTHN`,
`url` = `create` or `get`, and the options JSON as the body.

- Generated JS: `webauthn(creds, kind, optionsJson)` base64url-decodes `challenge`,
  `user.id` and `allowCredentials`/`excludeCredentials` ids, calls `creds[kind]({ publicKey })`, and
  returns JSON with `id`, `rawId` and `response.{clientDataJSON,attestationObject}` for `create`
  (or `authenticatorData`, `signature`, `userHandle` for `get`), all base64url.
  `pumpRequests(e, handle, fetchImpl, creds)` takes the credentials object (default
  `navigator.credentials`); a ceremony failure delivers `{"error": ...}` with status 0 instead of
  throwing.
- Consumer side: the app queues the request like any other (`bridge.request("WEBAUTHN", "create",
  optionsJson)`) and its delivery hook receives the JSON body.

`fixtures/hello/host_smoke.mjs` (dev-only) proves both: it clicks `Save` and asserts the queued
record reaches an injected save sink with the right name and MIME; it queues a WebAuthn `create`
request and asserts the options arrive as bytes (`challenge` `[1,2,3]`, `user.id` `[4,5,6]`) and
that the delivered JSON carries `rawId: "AQID"`, `clientDataJSON: "CQk"` and
`attestationObject: "Bw"`. A rejected ceremony is asserted to surface as an error payload.
