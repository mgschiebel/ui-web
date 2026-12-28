# Browser host boundary

How this repo splits the browser host between Blood (the deliverable) and the one generated
JavaScript artifact. Decided by this workstream under the Skaldsaga handoff
("Pure-Blood web UI": all host logic in wasm, minimal generated bootstrap, MIT, ABI v2).

## Decision: a Canvas2D draw-command list

The host keeps upstream `ui.web`'s rendering model: the frame planes are painted with the browser's
2D canvas, and the browser does the text shaping and glyph rasterization that `fillText` gives.

Why not WebGPU (the native `pkg/ui` path, which the plane contract was designed for):

- Glyph rasterization and shaping live in the platform shell upstream (CoreText, HarfBuzz,
  DirectWrite). In a browser they can only come from canvas text APIs or a font stack we would have
  to write in Blood; either way WebGPU needs an atlas pipeline the bootstrap would have to feed.
- That trades a ~1500-line faithful port of `render.js` for a new text/atlas subsystem plus a much
  larger bootstrap, with no benefit to a text-first writing app.
- Canvas2D keeps the port honest: `render.js` semantics are the spec and its test suite is the
  oracle, so parity is checkable.

Revisit only if profiling shows Canvas2D is the bottleneck for the writing surface, or if a
glyph-atlas package lands in Blood that the host can reuse.

## Contract between the wasm module and the bootstrap

1. **Frame surface (ABI v2, import-free).** `open_surface`/`step_surface`/`edit_surface`/
   `read_surface_*`/`close_surface` exactly as in [`abi-v2.md`](abi-v2.md). This stays import-free so
   the module remains drivable by official `pkg/ui` tooling.
2. **Draw commands.** Blood walks the planes and appends device-independent paint commands to a
   command buffer in wasm memory: begin/clip/restore, rect and rounded-rect fills, gradients,
   shadows, glass and vibrancy layers, text runs (bytes + face + size + baseline), images, strokes.
   Each command is a fixed-size record with a tag, so the executor is a dispatch table.
3. **Executor.** Generated from the command table (a small generator in this repo, tooling, outside
   the purity rule). It maps tags to `CanvasRenderingContext2D` calls and must contain no decisions:
   ordering, batching, culling, band sweeps and clip resolution are all decided in Blood.
4. **Browser inputs.** The other direction is a small import set the bootstrap exposes: canvas
   metrics (`measure_text`, device pixel ratio, resize), animation-frame scheduling, and DOM/input
   events handed back in as `step_surface` event kinds.

## Growth rule

Any logic that can be decided without touching the DOM or the canvas belongs in Blood, including
culling, clip resolution, band ordering, snapshot invalidation and scheduling. A bootstrap file that
starts making layout, paint or scheduling decisions is a bug in this boundary.

## Command records

`packages/uiweb/cmd.blood` holds the vocabulary: 12 `u32` words per command (tag, two packed rgba
colors, eight float payloads as IEEE-754 bits, one reserved word), with tags for the transform,
clear, save/restore, paint reset, rect and rounded-rect clips, clip-to-current-path, rounded-rect
path, fill, solid and two-stop linear fill styles, shadow and stroke. `packages/uiweb/render.blood`
emits them for the quad plane; the executor reads colors as `r<<24|g<<16|b<<8|a`.
