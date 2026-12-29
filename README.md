# ui-web

uiweb host ported from pkg/ui.web into pure Blood; keeps MIT attribution and wire ABI v2 compatibility with official pkg/ui. Part of the pure-Blood Skaldsaga ecosystem.

Status: pre-alpha scaffold, part of the pure-Blood Skaldsaga ecosystem. See the Skaldsaga handoff for the refactor plan.

## Layout

- `workspace.blood` — workspace pinned to Blood toolchain `0.0.25`
- `packages/uiweb/` — the port, each module with its `*_tests.blood`:
  - `abi.blood` — ABI v2 wire contract (header words, planes, strides, flags, edit codes)
  - `frame.blood` — typed decoder for the serialized frame header
  - `surface.blood` — ported `pkg/ui/web` surface (ABI v2 projection) plus `invalidate()`
  - `window.blood` — host lifecycle over `uiweb.Surface` (open, step + header write, edit)
  - `editor.blood` — field-editor bridge (grapheme splices, UTF-16/UTF-8 selection, IME)
  - `trap.blood` — wasm32 trap record decoding and message formatting
  - `cmd.blood` — device-independent draw-command records and builder
  - `render.blood` — quad painting (clips, suppression, bands, shadows) as commands
  - `stroke.blood` — line/bezier/arc strokes (trim windows, caps, dashes) as commands
  - `labels.blood` — text-run painting (clip union, alignment, banded y-scale) as commands
  - `a11y.blood` — accessibility role table and DOM projection (controls + names planes → mirror)
- `docs/abi-v2.md` — the wire contract in prose: 32-word header, 12 planes, record strides and code tables
- `docs/host-boundary.md` — the Blood/bootstrap split and the Canvas2D draw-command decision
- `docs/exports.md` — the wasm export surface, input/IME mapping, `std.hot` handles, smoke results
- `packages/uiweb/bootstrap.blood` — emits the browser bootstrap/executor JS from the Blood tables
- `tools/emit/` — writes the generated `bootstrap.js` and `index.html`
- `fixtures/hello/` — reference consumer: concrete app, the non-generic `@export`s, native tests,
  the generated artifacts, and the dev-only node smoke tests

The only non-Blood artifact this repo may ship is the minimal generated browser bootstrap.

## Check

```sh
blood check
blood test
blood lint
```

License: MIT (see LICENSE). Ported from `pkg/ui/web` — see NOTICE.
