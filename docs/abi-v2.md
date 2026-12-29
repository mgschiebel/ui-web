# ABI v2 wire contract (`ui.web` browser host)

The frame boundary between the browser bootstrap (JavaScript) and the host logic (WebAssembly
compiled from Blood). This repo must stay wire-compatible with official `pkg/ui` so it remains a
drop-in host: the same header, the same 12 planes, the same record strides and the same code tables.

- **Pinned upstream:** `ui.web` v0.0.25, `pkg/ui/web/js/abi.js` (+ `abi_check.js`, `surface.blood`).
- **Pinned here:** `packages/uiweb/abi.blood`, with `abi_tests.blood` asserting the numbers.
- **Provenance:** ported from `pkg/ui/web` (Copyright (C) 2026 Anomaly, MIT). See `NOTICE`.

When upstream bumps, diff `js/abi.js` against the tables below, update `abi.blood` and the test
literals together, and record the new upstream version here.

## Frame lifecycle

1. The bootstrap instantiates the module. **No imports are allowed** (`WebAssembly.Module.imports`
   must be empty), so the host cannot call into the DOM; everything crosses through linear memory.
2. The bootstrap allocates a 128-byte header (`HEADER_BYTES`) and lazily sized plane buffers with
   `blood_alloc(len, 16)`, and frees them with `blood_free(ptr, len)`.
3. `step_surface` runs one frame and writes the 32-word header (`write_header`): version, flags,
   the 12 plane counts, focus/selection/layer state, and an optional focused field value.
4. The bootstrap reads every count from the header, grows only the planes whose count exceeds their
   current capacity, and copies each non-empty plane out with `read_surface_<plane>`.
5. Plane buffers grow lazily and there is no fixed item cap. `read_surface_*` takes
   `(handle, out_ptr, cap)` and returns the number of items written; if `cap` is too small it returns
   the required count, which the bootstrap treats as "nothing copied, reallocate and stay hidden"
   (stale heap bytes must never be presented).
6. Byte views into linear memory are valid only until the next `step`/`edit`/`close` call, which may
   reuse the buffer or detach it on `memory.grow`.

## Header (32 `u32` words, 128 bytes)

`u64` fields occupy two words, low half first. Words 26..=31 are written as zero.

| Word | Byte | Field | Type | Meaning |
| ---: | ---: | --- | --- | --- |
| 0 | 0 | `abi` | u32 | Wire version, must be `2`. |
| 1 | 4 | `flags` | u32 | `FLAG_*` bits + wakeup bits. |
| 2 | 8 | `quads` | u32 | Count, plane 0. |
| 3 | 12 | `tris` | u32 | Count, plane 1. |
| 4 | 16 | `icons` | u32 | Count, plane 2. |
| 5 | 20 | `runs` | u32 | Count, plane 3. |
| 6 | 24 | `glyphs` | u32 | Count, plane 4. |
| 7 | 28 | `strokes` | u32 | Count, plane 5. |
| 8 | 32 | `images` | u32 | Count, plane 6. |
| 9 | 36 | `clips` | u32 | Count, plane 7. |
| 10 | 40 | `textBytes` | u32 | Byte length, plane 8. |
| 11 | 44 | `controls` | u32 | Count, plane 9. |
| 12 | 48 | `nameBytes` | u32 | Byte length, plane 10. |
| 13 | 52 | `surfaces` | u32 | Count, plane 11. |
| 14-15 | 56 | `focus` | u64 | Focused node id (`0` = none). |
| 16-17 | 64 | `deadlineNs` | u64 | Earliest timer deadline, valid with `FLAG_HAS_DEADLINE`. |
| 18 | 72 | `selectionAnchor` | u32 | UTF-8 byte offset in the focused field. |
| 19 | 76 | `selectionCaret` | u32 | UTF-8 byte offset in the focused field. |
| 20 | 80 | `glassLayers` | u32 | Glass layer count for the frame. |
| 21 | 84 | `glyphLayers` | u32 | Glyph layer count for the frame. |
| 22-23 | 88 | `focusRev` | u64 | Revision of the focused field's value. |
| 24 | 96 | `focusValueAt` | u32 | Offset into `text`, valid with `FLAG_HAS_FOCUS_VALUE`. |
| 25 | 100 | `focusValueLen` | u32 | Length into `text`, valid with `FLAG_HAS_FOCUS_VALUE`. |
| 26-31 | 104-127 | — | — | Reserved, written zero. |

`HEADER_WORDS = 32`, `HEADER_BYTES = 128`, `HEADER_USED_WORDS = 26`, `ABI_VERSION = 2`.

## Planes

Twelve planes, in header order, pulled in this order after each step. `text` and `names` are byte
planes (stride 1).

| # | Plane | Count field (word) | Stride | Item |
| ---: | --- | --- | ---: | --- |
| 0 | `quads` | `quads` (2) | 80 | `ui.engine.QuadInst` |
| 1 | `tris` | `tris` (3) | 64 | `ui.engine.TriInst` |
| 2 | `icons` | `icons` (4) | 48 | `ui.engine.IconRun` |
| 3 | `runs` | `runs` (5) | 64 | `ui.engine.TextRun` |
| 4 | `glyphs` | `glyphs` (6) | 32 | `ui.engine.GlyphInst` |
| 5 | `strokes` | `strokes` (7) | 64 | `ui.engine.StrokeInst` |
| 6 | `images` | `images` (8) | 64 | `ui.engine.ImageInst` |
| 7 | `clips` | `clips` (9) | 32 | `ui.engine.ClipRect` |
| 8 | `text` | `textBytes` (10) | 1 | UTF-8 bytes (labels, values, names) |
| 9 | `controls` | `controls` (11) | 64 | `ui.engine.A11yNode` |
| 10 | `names` | `nameBytes` (12) | 1 | UTF-8 bytes referenced by `controls` |
| 11 | `surfaces` | `surfaces` (13) | 64 | `SurfaceWire` (`ui.engine.SurfacePlacement`) |

Not a plane: `ui.engine.FrameUniforms`, stride 16 (renderer uniform block).

`runs` reference `text` and `clips` by index, so `text` and `clips` must be pulled before runs are
interpreted; `controls` reference `names` by `*_at` / `*_len` byte offsets.

## Header flags and wakeup

| Flag | Value | Meaning |
| --- | ---: | --- |
| `FLAG_BUSY` | 1 | Frame warrants redraw (always set with `ANIMATING`/`HAS_DEADLINE`). |
| `FLAG_RING` | 2 | Keyboard focus ring visible. |
| `FLAG_ANIMATING` | 4 | Draw next vsync. |
| `FLAG_HAS_DEADLINE` | 8 | `deadlineNs` holds the earliest timer deadline. |
| `FLAG_QUIT` | 16 | Window quit; the host must be closed. |
| `FLAG_HAS_FOCUS_VALUE` | 32 | `focusValueAt/Len` in `text` hold the focused field's value. |
| `FLAG_MODAL` | 64 | A visible `Role.Dialog` sits in an input-blocking overlay. |

Wakeup decoding (`decode_wakeup`): `QUIT` -> idle, else `ANIMATING` -> now, else `HAS_DEADLINE` ->
at(deadlineNs), else idle. Quit wins over now, now over at.

## Surface and control bits

| Name | Value | Meaning |
| --- | ---: | --- |
| `SURFACE_VISIBLE` | 1 | `SurfaceWire.flags`: portal is visible. |
| `SURFACE_OVERLAY` | 2 | `SurfaceWire.flags`: portal draws in the overlay layer. |
| `CTRL_OVERLAY` | 128 | `A11yNode.flags`, u8: control came from the overlay layer. Must not collide with a11y flags (1..32). |

`A11Y_FLAG`: checked 1, expanded 2, selected 4, disabled 8, selectable 16, readOnly 32.
`ROLE`: group 0, grid 1, scrollView 2, list 3, listItem 4, heading 5, label 6, button 7, textField 8,
switch 9, dialog 10, embed 11, radioButton 12, image 13.

## Edit operation codes

`edit_surface(handle, id, now_ns, basis, command, anchor, caret, data_ptr, data_len) -> u32`
(0 = rejected). `anchor`/`caret` are UTF-8 byte offsets, snapped down to grapheme boundaries;
`data_len` is capped by `MAX_EDIT_BYTES` (1 MiB); `basis` is the `focusRev` the caller edited
against and must match the field's current `text_rev`.

| Code | Operation | `FieldOperation` |
| ---: | --- | --- |
| 0 | `EDIT_SELECT` | `Select` |
| 1 | `EDIT_TYPE` | `Type` |
| 2 | `EDIT_PASTE` | `Paste` |
| 3 | `EDIT_BACKSPACE` | `Backspace` |
| 4 | `EDIT_FORWARD_DELETE` | `ForwardDelete` |
| 5 | `EDIT_CUT` | `Cut` |
| 6 | `EDIT_UNDO` | `Undo` |
| 7 | `EDIT_REDO` | `Redo` |
| 8 | `EDIT_COMMIT` | `Commit` |

## Record field offsets

Pinned upstream by `abi_check.js` against `pkg/ui`'s C ABI (`ui_types.h`) and packed structs. The
port consumes these layouts from `ui`/`ui.web` types rather than redefining them; `abi_tests.blood`
asserts every stride against `std.mem.size_of` of the real type. Field offsets are not re-asserted
here: they come from the same struct definitions the offsets above are documented from.

`QuadInst` (80): rect 0, clip 16, kind 32, flags 36, radii 40, border 48, fill 56, secondInk 64,
shadow 72.

`TextRun` (64): rect 0, clip 16, byteOff 32, byteLen 36, sizeMilli 40, face 42, align 43, rgba 44,
shift 48, loose 56, fadeY 60.

`StrokeInst` (64): ctrl 0, endW 16, arc 32, ink 40, meta 48.

`ClipRect` (32): rect 0, radii 16.

`A11yNode` (64): id 0, parent 8, x 16, y 20, w 24, h 28, labelAt 32, labelLen 36, valueAt 40,
valueLen 44, posInSet 48, setSize 52, role 56, flags 57, reserved 58, pad 60.

`SurfaceWire` (64): slotId 0, flags 4, x 8, y 12, w 16, h 20, tl 24, tr 28, br 32, bl 36, clipX 40,
clipY 44, clipW 48, clipH 52, pad0 56, pad1 60.

## Renderer and input code tables

Bit and code values the renderer/input ports must reproduce exactly.

- Quad kind: rect 0, vibrancy 1, glass 2, glassPill 3, glow 4, gradient 5.
- Stroke kind: line 0, bezier 1, arc 2.
- Quad flags/bits: `QUAD_OVERLAY` 4, `QUAD_FROST` 16, `QUAD_CLIP_INDEX` 32, `QUAD_FIELD_MARK` 64,
  overlay band shift 8 with mask `0xff00`.
- Stroke bits: `CAP_ROUND` 1, `CAP_DASH` 16.
- Run bits: `RUN_BANDED` 8, `RUN_CLIP_INDEX` 64, `RUN_OVERLAY` 128; `NO_CLIP` `0xffffffff`.
- Icon bits: `ICON_CLIP_INDEX` 64.
- Face: regular 0, medium 1, semibold 2, bold 3, mono 4, light 5, tabularMono 6, user 16.
- Event kinds: tick 1, resize 2, move 3, down 4, up 5, scroll 6, key 7, text 8, menu 9, quit 10,
  hotkey 11, blur 12, focus 13, mods 14, preedit 15, commit 16, a11yAction 17.
- A11y actions: press 1, focus 2, voice 3.
- WGSL `@group(0)` bindings: uniforms 0, quads 1, glyphs 2, clips 3, strokes 4, images 5, atlas 6,
  atlasSamp 7, triangles 8.

These land in `abi.blood` with the modules that consume them (renderer, input bridge) so no value
is pinned here without a test.

## Export surface

As invoked by the browser bootstrap. Exact wasm parameter widths are fixed by our export layer and
must match these call sites; `handle` and nanosecond timestamps are `u64` (JS `BigInt`).

| Export | Signature (JS view) | Returns |
| --- | --- | --- |
| `blood_alloc` | `(bytes, align) -> ptr` | Allocation address, `0` on failure. |
| `blood_free` | `(ptr, bytes) -> ()` | — |
| `open_surface` | `(width: f32, height: f32, reduced: u32) -> handle` | `0` on failure. |
| `step_surface` | `(handle, now_ns, kind, mods, a, b, header_ptr, header_words) -> u32` | `0` = frame rejected. |
| `edit_surface` | `(handle, id, now_ns, basis, command, anchor, caret, data_ptr, data_len) -> u32` | `0` = edit rejected. |
| `read_surface_<plane>` | `(handle, out_ptr, cap) -> u32` | Items written, or required count if `cap` is too small. |
| `close_surface` | `(handle) -> ()` | — |

`step_surface` is also how input arrives: `kind` is one of the event kinds above with `mods` and the
two payload words (`a`, `b`), so a frame and an event are a single call.

## Scope

In scope: this contract, the host logic in Blood, and the ABI constants/conformance tests.
Out of scope: the generated browser bootstrap (the only non-Blood artifact, added later), DOM
rendering, and any Node-based tooling. Tests here run under `blood test` only.
