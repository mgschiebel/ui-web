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
```

`fixtures/hello/smoke.mjs` is dev tooling, not shipped source (excluded in `purity.config.blood`).
It asserts the module is import-free, then drives `open_surface -> step_surface -> read_cmds ->
read_surface_quads -> read_surface_controls -> text_base -> close_surface`, checks the ABI word and
plane counts, that the command stream opens with `SET_TRANSFORM`/`CLEAR`, and that a closed handle
is rejected. `blood test` runs the same path natively from `fixtures/hello/hello_tests.blood`.
