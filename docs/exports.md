# The `@export` layer

The wasm module the bootstrap drives. Signatures follow upstream `pkg/ui/web` `window.js` exactly
(`docs/abi-v2.md` § Export surface), so the host stays drop-in.

## Status: blocked on state ownership (Blood 0.0.25)

Every `@export` must be non-generic and the module has no mutable statics (a top-level
`priv let ... = 0` is refused as an unsupported item), so an open window cannot be reached by the
next call: `open_surface` must return a `u64` the JS hands back later.

The only raw-memory facilities in 0.0.25 are `std.ffi.Ptr`/`MutPtr` (`from_raw`, `read`, `write`,
`add`, `byte_add`, all `needs { std.Unsafe }`), and every one of `read`/`write`/`read_at`/`write_at`
is bounded `T: std.Copy`. A `Host<A, Msg>` holds a `Surface` (vectors) and the app, so it is never
`Copy`, and no API turns an allocation or a slice into an address (`std.Box.view_of` yields a
borrowed slice with no `ptr` accessor). Copy-in/copy-out cannot recover a retained UI either.

`tools/ui-preview/frame.blood` upstream is the authoritative pattern; it is not in the fetched
`ui.web` package and the repository paths we tried return 404, so it could not be checked here.

## Consequence

The export layer is app-side: this package ships the plain Blood entry points it needs and the
consumer (a concrete `Msg`, one window) owns its own exports and its own state. `uiweb` cannot
export generic handles until Blood offers mutable module state or a non-`Copy` pointer read.

Settled regardless of that choice (keep the copy-into-caller-buffer API for drop-in compatibility):

| Export | Signature | Notes |
| --- | --- | --- |
| `open_surface` | `(width: f32, height: f32, reduced: u32) -> u64` | `0` = failure. |
| `step_surface` | `(handle, now_ns, kind, mods, a, b, header: [u32]) -> u32` | Writes `HEADER_WORDS`, `1` = ok. |
| `edit_surface` | `(handle, id, now_ns, basis, command, anchor, caret, data: [u8]) -> u32` | `0` = rejected. |
| `read_surface_<plane>` | `(handle, out: [T]) -> u32` | Items written, or required count when short. |
| `read_cmds` | `(handle, out: [u32]) -> u64` | Words written, or required length when short. |
| `text_base` | `(handle) -> u64` | Text-plane pointer in the low half, length in the high half. |
| `close_surface` | `(handle)` | — |

`read_cmds` maps to `CmdBuf.copy_into` and `read_surface_<plane>` to `ui.web.Surface.copy_*`; both
are implemented and tested natively. `text_base` is only meaningful once a handle can be retained.

## Option 1 does not fix it

An app-side fixture has exactly the same limitation: it is still a wasm module with no mutable
static, and the missing primitive is address acquisition, not generics. Probed in 0.0.25:

- `buf<T>` is not nameable from a package (`unbound_name: buf`), so a `Box<T>` cannot be rebuilt
  from an address; `std.Box`'s `slot` is private with no constructor.
- `std.Box.view`/`view_of` return borrowed slices with no `ptr` accessor, so an allocation cannot
  be turned back into an address to hand out.
- `std.ffi.Ptr`/`MutPtr` need `T: std.Copy` for every read and write.

So no module, package-side or app-side, can retain a `Host` (or any non-`Copy` value) between two
export calls. What a fixture *can* prove today is the stateless half of the ABI: instantiate,
step one frame from a message, write the header, copy every plane and the command buffer into
caller memory, and resolve text ranges — everything except handle retention.

The blocking ask for upstream Blood is one of: mutable module state, a non-`Copy` `Ptr.view`/
`Ptr.read`, or a public address-of for a heap value.
